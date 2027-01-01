// stj_editor.js
(function() {
    const MODULE_NAME = 'stj_editor';

    // ============================================================
    // ★ 自動キャラカード出力の抑止・スロットル機構
    //   ギャラリー開閉やエディタ再オープンのような「読み込み」では
    //   PNG アップロードを発生させない。
    // ============================================================
    let _autoExportSuppressCount = 0;
    let _autoExportSuppressUntil = 0;
    let _lastAutoExportAt = 0;
    const AUTO_EXPORT_MIN_INTERVAL_MS = 30000;  // 自動出力は最短30秒間隔
    
    window.StjAutoExport = {
        suppress(reason = '') {
            _autoExportSuppressCount++;
            console.debug(`[STJ Editor] 🔇 auto-export suppress: ${reason} (${_autoExportSuppressCount})`);
        },
        resume(reason = '') {
            _autoExportSuppressCount = Math.max(0, _autoExportSuppressCount - 1);
            console.debug(`[STJ Editor] 🔈 auto-export resume: ${reason} (${_autoExportSuppressCount})`);
        },
        // 解除後も一定時間は trailing タイマーを無効化する
        suppressFor(ms = 3000) {
            _autoExportSuppressUntil = Math.max(_autoExportSuppressUntil, Date.now() + ms);
        },
        isSuppressed() {
            return _autoExportSuppressCount > 0 || Date.now() < _autoExportSuppressUntil;
        },
        shouldThrottle(silent) {
            if (!silent) return false;               // 手動出力は常に許可
            return (Date.now() - _lastAutoExportAt) < AUTO_EXPORT_MIN_INTERVAL_MS;
        },
        markDone() { _lastAutoExportAt = Date.now(); },
    };
    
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
    // ★ gic.js と共有する定数（gic.js 側は独立して定義しているが、
    //   stj_editor.js から sync 関数内で参照するためここでも定義する）
    const UNREGISTER_EXCLUDED_KEYS = new Set(['default', 'thumbnail']);

    const mediaCache = new Map();
    const MEDIA_CACHE_FALSE_TTL_MS = 3000;
    const MEDIA_CHECK_TIMEOUT_MS = 5000;

    // ===== 動画サムネイルキャッシュ =====
    const THUMB_SUFFIX = '_thum.png';
    const THUMB_EXIST_CACHE_TTL_MS = 60000;
    const _stjThumbUrlCache = new Map();
    const stjPreviewImageCache = new Map();
    const _stjThumbExistCache = new Map();

    let stjModalEl = null;
    let outsideClickHandlerInstalled = false;
    let helpOutsideHandlerInstalled = false;
    let modalOpenedTimestamp = 0;
    const MODAL_OPEN_GUARD_MS = 300;

    let confirmDialogEl = null;
    let pendingDeleteCallback = null;
    let pendingCancelCallback = null;
    let messageDialogEl = null;

    let isDialogActive = false;

    // ===== Cell Popup Modal 状態 =====
    let currentCellModal = null;
    let currentModalCell = null;
    let modalOriginalKeyword = '';
    let modalOriginalImages = [];

    // ===== セルモーダル レンダートークン =====
    let _currentGridRenderToken = 0;

    // ===== オートセーブ用 =====
    let _autoSaveTimer = null;
    
    let _pendingDeleteUid = null;
    let _pendingDeleteKw = null;
    let _pendingDeleteAt = 0;
    
    // ===== エディタ初期化中フラグ =====
    let _editorLoading = false;
    const previewLoadGen = new WeakMap();
    const _explicitlyDeletedKeys = new Set();

    const STJ_MIGRATION_META_NS = 'image_display_extension_meta';
    const STJ_MIGRATION_FLAG_KEY = 'foreign_cleaned_version';
    const STJ_MIGRATION_VERSION = 1;

    function isMigrationDoneForChar(charName) {
        if (!charName) return false;
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            if (char?.name !== charName) return false;
            const v = char?.data?.extensions?.[STJ_MIGRATION_META_NS]?.[STJ_MIGRATION_FLAG_KEY] || 0;
            return v >= STJ_MIGRATION_VERSION;
        } catch (e) { return false; }
    }

    function markMigrationDoneForChar(charName) {
        if (!charName) return false;
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            if (char?.name !== charName) return false;
            if (!char.data) char.data = {};
            if (!char.data.extensions) char.data.extensions = {};
            if (!char.data.extensions[STJ_MIGRATION_META_NS]) {
                char.data.extensions[STJ_MIGRATION_META_NS] = {};
            }
            char.data.extensions[STJ_MIGRATION_META_NS][STJ_MIGRATION_FLAG_KEY] = STJ_MIGRATION_VERSION;
            if (window.CharStore?.saveCharacterExtension) {
                window.CharStore.saveCharacterExtension(
                    STJ_MIGRATION_META_NS,
                    char.data.extensions[STJ_MIGRATION_META_NS],
                    { immediate: true }
                );
            }
            return true;
        } catch (e) { return false; }
    }

    // ===== ★ 動画サムネイル用 🎬 バッジのCSS注入 =====
    (function injectStjVideoBadgeStyle() {
        if (document.getElementById('stj-video-badge-style')) return;
        const style = document.createElement('style');
        style.id = 'stj-video-badge-style';
        style.textContent = `
            .stj-video-badge {
                position: absolute !important;
                top: 50% !important;
                left: 50% !important;
                transform: translate(-50%, -50%) !important;
                font-size: 24px !important;
                line-height: 1 !important;
                pointer-events: none !important;
                z-index: 10 !important;
                opacity: 0.95 !important;
                user-select: none !important;
                -webkit-user-select: none !important;
                filter:
                    drop-shadow(1px 0 0 #ffffff)
                    drop-shadow(-1px 0 0 #ffffff)
                    drop-shadow(0 1px 0 #ffffff)
                    drop-shadow(0 -1px 0 #ffffff)
                    drop-shadow(1px 1px 0 #ffffff)
                    drop-shadow(-1px -1px 0 #ffffff)
                    drop-shadow(1px -1px 0 #ffffff)
                    drop-shadow(-1px 1px 0 #ffffff)
                    drop-shadow(0 2px 3px rgba(0, 0, 0, 0.9)) !important;
            }
        `;
        document.head.appendChild(style);
    })();

    // ===== ★ ツリーレイアウト用 CSS 注入 =====
    (function injectStjTreeLayoutStyle() {
        if (document.getElementById('stj-tree-layout-style')) return;
        const style = document.createElement('style');
        style.id = 'stj-tree-layout-style';
        style.textContent = `
            #stj_keywords_container.stj-tree-mode {
                position: relative !important;
                display: block !important;
                padding: 0 !important;
                margin: 0 !important;
                min-height: 600px;
                max-width: 100%;
                width: 100% !important;
                min-width: 0 !important;
                overflow: auto;
                overflow-x: hidden !important;
            }
            #stj_export_modal #stj_keywords_container.stj-tree-mode {
                overflow-x: hidden !important;
            }
            #stj_keywords_container.stj-tree-mode > .stj-tree-horizontal-scrollbar {
                position: fixed;
                top: 5vh;
                left: 0;
                z-index: 150;
                display: block;
                width: 100%;
                min-height: 16px;
                padding: 0;
                overflow-x: auto;
                overflow-y: hidden;
                scrollbar-width: inherit;
                scrollbar-color: inherit;
                background: #333;
                cursor: default;
                box-sizing: border-box;
            }
            #stj_keywords_container.stj-tree-mode > .stj-tree-horizontal-scrollbar > .stj-tree-horizontal-scrollbar-content {
                height: 1px;
                pointer-events: none;
            }
            #stj_keywords_container.stj-tree-mode > .stj-keyword-item {
                position: absolute !important;
                flex: none !important;
                display: flex !important;
                flex-direction: column;
                margin: 0 !important;
                box-sizing: border-box;
                z-index: 1;
                transition: left 0.15s ease, top 0.15s ease;
            }
            #stj_keywords_container.stj-tree-mode > .stj-keyword-item.stj-start-entry {
                border: 4px solid #ffffff !important;
            }
            #stj_keywords_container.stj-tree-mode > .stj-keyword-item > .stj-image-preview {
                flex: 1 1 auto;
                min-height: 0;
                overflow: hidden;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            #stj_keywords_container.stj-tree-mode > .stj-keyword-item > .stj-image-preview > img,
            #stj_keywords_container.stj-tree-mode > .stj-keyword-item > .stj-image-preview > video {
                max-width: 100%;
                max-height: 100%;
                object-fit: contain;
            }
            #stj_keywords_container.stj-tree-mode > .stj-keyword-item > .stj-keyword-display {
                flex: 0 0 auto;
                text-align: center;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                padding: 4px 2px;
                font-size: 12px;
            }
            #stj_keywords_container.stj-tree-mode > .stj-tree-svg {
                position: absolute;
                top: 0;
                left: 0;
                pointer-events: none;
                overflow: visible;
                z-index: 0;
            }
            #stj_keywords_container.stj-tree-mode > .stj-tree-dots-svg {
                position: absolute;
                top: 0;
                left: 0;
                pointer-events: none;
                overflow: visible;
                z-index: 2;
                transform-origin: 0 0;
            }
            #stj_keywords_container.stj-tree-mode .stj-tree-bottom-left-other .stj-keyword-item {
                position: relative !important;
                left: auto !important;
                top: auto !important;
                flex: 0 0 auto !important;
            }
        `;
        document.head.appendChild(style);
    })();

    function resolveDropTargetCell(cell) {
        if (!cell) return null;

        // 独立セルパネルのカードは本体セルの複製
        if (cell._stjSourceCell && document.body.contains(cell._stjSourceCell)) {
            return cell._stjSourceCell;
        }
        if (cell.classList.contains('stj-standalone-cell-item')) {
            const container = document.getElementById('stj_keywords_container');
            if (!container) return null;
            const uid = cell.getAttribute('data-entry-uid') || '';
            const kw  = (cell.getAttribute('data-keyword') || '').trim();
            const list = Array.from(container.querySelectorAll(':scope > .stj-keyword-item'));
            return (uid && list.find(c => getCellUid(c) === uid))
                || (kw  && list.find(c => getCellKeyword(c).trim() === kw))
                || null;
        }
        return cell;
    }
    
    // ===== セルデータヘルパー =====
    function getCellImages(cell) {
        try {
            const raw = cell.getAttribute('data-image-list');
            if (!raw) return [];
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return [];
            return arr.filter(name =>
                typeof name === 'string' &&
                /\.(png|jpe?g|gif|webp|avif|bmp|mp4|webm)$/i.test(name)
            );
        } catch (e) { return []; }
    }

    function setCellImages(cell, arr) {
        cell.setAttribute('data-image-list', JSON.stringify(arr || []));
    }

    function getCellKeyword(cell) {
        return cell.getAttribute('data-keyword') || '';
    }

    function setCellKeyword(cell, kw) {
        cell.setAttribute('data-keyword', kw || '');
        const display = cell.querySelector('.stj-keyword-display');
        if (display) display.textContent = kw || '';
    }

    function findDuplicateKeyword(currentCell, keyword) {
        if (!currentCell || !keyword || typeof keyword !== 'string') return null;
        const target = keyword.trim();
        if (!target) return null;

        const cells = document.querySelectorAll('#stj_keywords_container .stj-keyword-item');
        for (const cell of cells) {
            if (cell === currentCell) continue;
            if (getCellKeyword(cell).trim() === target) {
                return cell;
            }
        }
        return null;
    }

    function showKeywordDuplicateWarning(keyword) {
        const message = _t('stj.keyword_dup_msg',
            `既に同じキーワードが設定されています: 「${keyword}」`,
            { keyword });

        try {
            if (typeof window.toastr !== 'undefined' && typeof window.toastr.warning === 'function') {
                window.toastr.warning(message, _t('stj.keyword_dup_toast_title', 'キーワード重複'), {
                    timeOut: 3000,
                    positionClass: 'toast-top-center',
                });
                return;
            }
        } catch (e) { /* fallthrough */ }

        const existing = document.getElementById('stj_kw_dup_alert');
        if (existing) existing.remove();

        const alertDiv = document.createElement('div');
        alertDiv.id = 'stj_kw_dup_alert';
        alertDiv.textContent = message;
        Object.assign(alertDiv.style, {
            position: 'fixed', top: '50%', left: '50%',
            transform: 'translate(-50%, -50%)', padding: '16px 28px',
            background: 'rgba(220, 38, 38, 0.95)', color: '#fff',
            fontSize: '16px', fontWeight: 'bold', borderRadius: '8px',
            boxShadow: '0 8px 30px rgba(0,0,0,0.6)', zIndex: '25000',
            pointerEvents: 'none', textAlign: 'center',
            maxWidth: '90vw', border: '2px solid #fff',
        });
        document.body.appendChild(alertDiv);
        setTimeout(() => {
            alertDiv.style.transition = 'opacity 0.3s ease';
            alertDiv.style.opacity = '0';
            setTimeout(() => alertDiv.remove(), 300);
        }, 2500);
    }

    function _stjReadCellKeywordClean(cell) {
        if (!cell) return '';
        try {
            if (typeof getCellKeyword === 'function') {
                const kw = String(getCellKeyword(cell) || '').trim();
                if (kw) return kw;
            }
        } catch (_) { /* ignore */ }

        const candidates = [
            cell.dataset?.keyword,
            cell.getAttribute?.('data-keyword'),
            cell.querySelector?.('.stj-keyword-display')?.textContent,
        ];
        for (const raw of candidates) {
            const cleaned = String(raw || '').replace(/\s+/g, ' ').trim();
            if (cleaned) return cleaned;
        }
        return '';
    }
    
    function _stjCollectCurrentlyDisplayedKeywords() {
        const activeKeywords = new Set();
        const modalEl = document.getElementById('stj_export_modal');
        if (!modalEl) return activeKeywords;

        const selectors = [
            '#stj_keywords_container > .stj-keyword-item',
            '#stj_standalone_body > .stj-standalone-cell-item',
        ];

        const cells = modalEl.querySelectorAll(selectors.join(', '));
        cells.forEach((cell) => {
            if (!cell || !cell.isConnected) return;
            const kw = _stjReadCellKeywordClean(cell);
            if (!kw) return;

            for (const raw of [kw]) {
                const cleaned = raw.replace(/\s+/g, ' ').trim();
                if (!cleaned) continue;
                activeKeywords.add(cleaned);
                cleaned
                    .split(',')
                    .map((part) => part.trim())
                    .filter(Boolean)
                    .forEach((part) => activeKeywords.add(part));
            }
        });
 
        return activeKeywords;
    }

    function _stjDetachOrphanedKeysFromBagAndSettings(charName, detachedKeysSet) {
        if (!charName || !detachedKeysSet || detachedKeysSet.size === 0) return;

        try {
            const ctx = getSTContext?.();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            const bagState = char?.data?.extensions?.image_display_bag_state;
            if (bagState && typeof bagState === 'object') {
                let bagChanged = false;
                for (const key of detachedKeysSet) {
                    const bagKey = `kw::${key}`;
                    if (Object.prototype.hasOwnProperty.call(bagState, bagKey)) {
                        delete bagState[bagKey];
                        bagChanged = true;
                    }
                }
                if (bagChanged) {
                    window.CharStore?.saveCharacterExtension?.(
                        'image_display_bag_state',
                        bagState,
                        { immediate: true, replace: true }
                    );
                }
            }
        } catch (err) {
            console.warn('[STJ Editor] bag_state 残骸キーワード解除エラー:', err);
        }

        try {
            if (typeof getExtensionSettings === 'function') {
                const stjSettings = getExtensionSettings();
                const charData = stjSettings?.[charName];
               if (charData && Array.isArray(charData.keywords)) {
                    const nextKeywords = charData.keywords.filter((item) => {
                        const itemKw = String(item?.keyword || '').trim();
                        if (!itemKw) return true;
                        return !detachedKeysSet.has(itemKw);
                    });
                    if (nextKeywords.length !== charData.keywords.length) {
                        charData.keywords = nextKeywords;
                        if (typeof persistSettings === 'function') {
                            persistSettings();
                        }
                    }
                }
            }
        } catch (err) {
            console.warn('[STJ Editor] stjSettings 残骸キーワード解除エラー:', err);
        }
    }

    function _stjRequestGalleryRefresh(charName, detachedFiles) {
        const targetChar =
            charName ||
            document.getElementById('stj_char_name_display')?.textContent?.trim() ||
            detectCharacterNameFromDOM() ||
            '';

        try {
            window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                detail: { charName: targetChar, detachedFiles },
            }));
        } catch (_) { /* ignore */ }

        try {
            window.dispatchEvent(new CustomEvent('gic-image-map-updated', {
                detail: { charName: targetChar, detachedFiles },
            }));
        } catch (_) { /* ignore */ }

        try {
            if (typeof window.GicApi?.refreshGallery === 'function') {
                window.GicApi.refreshGallery(targetChar);
                return;
            }
            if (typeof window.GicApi?.renderGallery === 'function') {
                window.GicApi.renderGallery(targetChar);
                return;
            }
            const refreshBtn = document.querySelector('#gallery .refresh-gallery, #gallery [data-action="refresh"]');
            if (refreshBtn && typeof refreshBtn.click === 'function') {
                refreshBtn.click();
                return;
            }

            // ギャラリーが開いている場合、再オープン同期イベント相当で最新状態を反映
            const galleryEl = document.getElementById('gallery');
            const isGalleryVisible =
                galleryEl &&
                window.getComputedStyle(galleryEl).display !== 'none' &&
                window.getComputedStyle(galleryEl).visibility !== 'hidden';

            if (isGalleryVisible && targetChar) {
                window.dispatchEvent(new CustomEvent('gic-gallery-refresh-requested', {
                    detail: { charName: targetChar, detachedFiles },
                }));
            }
        } catch (_) { /* ignore */ }
    }

    function _stjSchedulePostDetachSync(charName) {
        const delays = [120, 450];
        for (const delay of delays) {
            setTimeout(() => {
                try {
                    const targetChar =
                        charName ||
                        document.getElementById('stj_char_name_display')?.textContent?.trim() ||
                        detectCharacterNameFromDOM() ||
                        '';
                    if (!targetChar) return;
                    reconcileOrphanedKeywordImages(targetChar, {
                        reloadForm: false,
                        saveImmediate: true,
                    });
                    _stjRequestGalleryRefresh(targetChar, []);
                } catch (err) {
                    console.warn('[STJ Editor] 解除後同期エラー:', err);
                }
            }, delay);
        }
    }

    function _stjPersistDetachedImageState(charName, imageMap, detachedKeysSet) {
        try {
            if (typeof saveImageMapToCharData === 'function') {
                saveImageMapToCharData(charName, imageMap);
            }
        } catch (err) {
            console.warn('[STJ Editor] saveImageMapToCharData 失敗:', err);
        }

        try {
            const ctx = typeof getSTContext === 'function' ? getSTContext() : window.SillyTavern?.getContext?.();
            const char =
                (Array.isArray(ctx?.characters) ? ctx.characters.find((c) => c?.name === charName) : null) ||
                ctx?.characters?.[ctx?.characterId] ||
                ctx?.character;

            if (char?.data?.extensions) {
                char.data.extensions.image_display_extension = imageMap;
            }

            if (window.CharStore?.saveCharacterExtension) {
                window.CharStore.saveCharacterExtension(
                    'image_display_extension',
                    imageMap,
                    { immediate: true, replace: true }
                );
            }

            // キャラクター自体の保存APIがあれば呼び出してF5後も残骸が戻らないようにする
            if (typeof window.saveCharacterDebounced === 'function') {
                window.saveCharacterDebounced();
            } else if (typeof ctx?.saveCharacterDebounced === 'function') {
                ctx.saveCharacterDebounced();
            } else if (typeof window.saveSettingsDebounced === 'function') {
                window.saveSettingsDebounced();
            }
        } catch (err) {
            console.warn('[STJ Editor] キャラクター拡張永続化エラー:', err);
        }

        _stjDetachOrphanedKeysFromBagAndSettings(charName, detachedKeysSet);
    }

    async function _stjCollectEffectiveKeywordsForReconcile(charName) {
        const keywords = _stjCollectCurrentlyDisplayedKeywords();
        if (keywords.size > 0) {
            return keywords;
        }

        // モーダルが閉じていてツリーDOMが未描画の場合でも、現在のワールドロアブックから正式キーワードを補完
        try {
            const worldName =
                window.LorebookExpansion?.getChoicesWorldName?.() ||
                window.LorebookExpansion?.getCurrentWorldName?.() ||
                null;
            if (!worldName) return keywords;

            const entries =
                window.world_info?.[worldName]?.entries ||
                window.SillyTavern?.getContext?.()?.world_info?.[worldName]?.entries ||
                null;
            if (!entries || typeof entries !== 'object') return keywords;

            for (const entry of Object.values(entries)) {
                if (!entry || typeof entry !== 'object') continue;
                const keys = Array.isArray(entry.key) ? entry.key : [];
                const comment = String(entry.comment || '').trim();
                if (comment) keywords.add(comment);
                for (const k of keys) {
                    const trimmed = String(k || '').trim();
                    if (trimmed) keywords.add(trimmed);
                }
            }
        } catch (_) { /* ignore */ }

        return keywords;
    }
    
    function reconcileOrphanedKeywordImages(charName, options = {}) {
        const { reloadForm = false, saveImmediate = true } = options;
        const targetCharName =
            charName ||
            document.getElementById('stj_char_name_display')?.textContent?.trim() ||
            detectCharacterNameFromDOM() ||
            '';
        if (!targetCharName) return { detachedKeys: [], detachedFiles: [] };
 
        const modalEl = document.getElementById('stj_export_modal');
        const container = document.getElementById('stj_keywords_container');
        if (!modalEl || !container || modalEl.style.display === 'none') {
            return { detachedKeys: [], detachedFiles: [] };
        }
 
        if (typeof _editorLoading !== 'undefined' && _editorLoading) {
            return { detachedKeys: [], detachedFiles: [] };
        }
        if (typeof _stjTreeLayoutInFlight !== 'undefined' && _stjTreeLayoutInFlight) {
            return { detachedKeys: [], detachedFiles: [] };
        }
 
        const imageMap = getCurrentImageMapFromCharData(targetCharName);
        if (!imageMap || typeof imageMap !== 'object') {
            return { detachedKeys: [], detachedFiles: [] };
        }
 
        const displayedKeywords = _stjCollectCurrentlyDisplayedKeywords();
        if (displayedKeywords.size === 0) {
            return { detachedKeys: [], detachedFiles: [] };
        }
 
        const reservedKeys = new Set(['default', 'thumbnail']);
        const detachedKeys = [];
        const detachedFiles = [];
 
        for (const [key, val] of Object.entries(imageMap)) {
            if (reservedKeys.has(key)) continue;
            const trimmedKey = String(key).trim();
            if (!trimmedKey) continue;
 
            const keyParts = trimmedKey
                .split(',')
                .map((part) => part.trim())
                .filter(Boolean);
 
            const isDisplayed =
                displayedKeywords.has(trimmedKey) ||
                keyParts.some((part) => displayedKeywords.has(part));
 
            if (!isDisplayed) {
                const files = Array.isArray(val) ? val : (val ? [val] : []);
                files.forEach((f) => {
                    if (typeof f === 'string' && f.trim()) {
                        detachedFiles.push(
                            (typeof extractFileNameFromPath === 'function' ? extractFileNameFromPath(f) : '') ||
                            f.trim()
                        );
                    }
                });
 
                if (typeof _explicitlyDeletedKeys !== 'undefined' && _explicitlyDeletedKeys) {
                    _explicitlyDeletedKeys.add(key);
                }
                delete imageMap[key];
                detachedKeys.push(key);
            }
        }
 
        if (detachedKeys.length > 0) {
            const detachedSet = new Set(detachedKeys.map((k) => String(k).trim()));
            if (typeof _explicitlyDeletedKeys !== 'undefined' && _explicitlyDeletedKeys) {
                detachedSet.forEach((k) => _explicitlyDeletedKeys.add(k));
            }
            window.ImageDisplayTombstones?.markDeleted?.(targetCharName, Array.from(detachedSet));
            _stjDeleteKeysFromAuthoritativeSources(targetCharName, detachedSet);
            _stjDetachOrphanedKeysFromBagAndSettings(targetCharName, detachedSet);
            _stjPersistDetachedImageState(targetCharName, imageMap, detachedSet);
 
            if (reloadForm && typeof populateFormFromImageMap === 'function') {
                populateFormFromImageMap(imageMap, true);
            }
 
            if (saveImmediate && typeof autoSave === 'function') {
                autoSave({ immediate: true });
            }
 
            _stjRequestGalleryRefresh(targetCharName, detachedFiles);

            try {
                window.dispatchEvent(new CustomEvent('stj-keyword-images-detached', {
                    detail: {
                        charName: targetCharName,
                        detachedKeys,
                        detachedFiles,
                    },
                }));
                _stjSchedulePostDetachSync(targetCharName);
            } catch (_) { /* ignore */ }

            console.log(
                '[STJ Editor] JSONツリー未表示キーワードの画像登録を解除しました（ギャラリーへ復帰）:',
                { detachedKeys, detachedFiles }
            );
        }

        return { detachedKeys, detachedFiles };
    }

    function _stjDeleteKeysFromAuthoritativeSources(charName, detachedKeysSet) {
        if (!charName || !detachedKeysSet || detachedKeysSet.size === 0) return false;

        let anyDeleted = false;
        const ctx =
            (typeof getSTContext === 'function' ? getSTContext() : null) ||
            window.SillyTavern?.getContext?.() ||
            null;

        const candidateChars = [];
        if (Array.isArray(ctx?.characters)) {
            for (const c of ctx.characters) {
                if (c?.name === charName) candidateChars.push(c);
            }
        }
        if (ctx?.characters?.[ctx?.characterId] && !candidateChars.includes(ctx.characters[ctx.characterId])) {
            candidateChars.push(ctx.characters[ctx.characterId]);
        }
        if (ctx?.character && !candidateChars.includes(ctx.character)) {
            candidateChars.push(ctx.character);
        }

        for (const char of candidateChars) {
            const ext = char?.data?.extensions?.image_display_extension;
            if (!ext || typeof ext !== 'object') continue;

            let changed = false;
            for (const k of detachedKeysSet) {
                if (Object.prototype.hasOwnProperty.call(ext, k)) {
                    delete ext[k];
                    changed = true;
                    anyDeleted = true;
                }
            }

            if (changed) {
                try {
                    if (typeof window.CharStore?.saveCharacterExtension === 'function') {
                        window.CharStore.saveCharacterExtension('image_display_extension', ext, {
                            immediate: true,
                            replace: true,
                            charName: char.name,
                        });
                    }
                } catch (err) {
                    console.warn('[STJ Editor] CharStore 削除保存エラー:', err);
                }
            }
        }

        // キャラクター保存APIを呼んでサーバー側へも反映
        if (anyDeleted) {
            try {
                if (typeof window.saveCharacterDebounced === 'function') {
                    window.saveCharacterDebounced();
                } else if (typeof ctx?.saveCharacterDebounced === 'function') {
                    ctx.saveCharacterDebounced();
                }
            } catch (err) {
                console.warn('[STJ Editor] saveCharacterDebounced 呼び出しエラー:', err);
            }
        }

        return anyDeleted;
    }
    
    function _stjCollectVisibleTreeKeywords() {
        const activeKeywords = new Set();
        const container = document.getElementById('stj_keywords_container');
        if (!container) return activeKeywords;

        container.querySelectorAll('.stj-keyword-item').forEach((cell) => {
            const dsKw = String(cell?.dataset?.keyword || '').trim();
            const inputEl = cell?.querySelector?.('input[type="text"], textarea, .stj-keyword-text');
            const labelKw = String(inputEl?.value ?? inputEl?.textContent ?? '')
                .replace(/\s+/g, ' ')
                .trim();

            if (dsKw) activeKeywords.add(dsKw);
            if (labelKw) activeKeywords.add(labelKw);

            // カンマ区切りキーも個別登録
            [dsKw, labelKw].filter(Boolean).forEach((raw) => {
                raw.split(',').map((s) => s.trim()).filter(Boolean).forEach((part) => {
                    activeKeywords.add(part);
                });
            });
        });

        return activeKeywords;
    }

    function pruneUnrenderedKeywordImages(charName) {
        const targetCharName =
            charName ||
            document.getElementById('stj_char_name_display')?.textContent?.trim() ||
            detectCharacterNameFromDOM() ||
            '';
        if (!targetCharName) return { removedKeys: [] };

        const container = document.getElementById('stj_keywords_container');
        const modalEl = document.getElementById('stj_export_modal');
        if (!container || !modalEl || modalEl.style.display === 'none') {
            return { removedKeys: [] };
        }

        const imageMap = getCurrentImageMapFromCharData(targetCharName);
        if (!imageMap || typeof imageMap !== 'object') {
            return { removedKeys: [] };
        }

        const visibleKeywords = _stjCollectVisibleTreeKeywords();
        const protectedKeys = new Set(['default', 'thumbnail']);
        const removedKeys = [];

        for (const key of Object.keys(imageMap)) {
            if (protectedKeys.has(key)) continue;
            const trimmedKey = String(key).trim();
            const keyParts = trimmedKey.split(',').map((s) => s.trim()).filter(Boolean);
            const isStillInTree =
                visibleKeywords.has(trimmedKey) ||
                keyParts.some((part) => visibleKeywords.has(part));

            if (!isStillInTree) {
                delete imageMap[key];
                removedKeys.push(key);
            }
        }

        if (removedKeys.length > 0) {
            saveImageMapToCharData(targetCharName, imageMap);
            try {
                if (typeof populateFormFromImageMap === 'function') {
                    populateFormFromImageMap(imageMap);
                }
                if (typeof autoSave === 'function') {
                    autoSave({ immediate: true });
                }
            } catch (_) { /* ignore */ }
            console.log('[STJ Editor] ツリー未表示キーワードの画像登録を解除しました:', removedKeys);
        }

        return { removedKeys };
    }
    
    function addImageToCell(cell, fileName) {
        if (!cell || !fileName) return false;
        const images = getCellImages(cell);
        if (images.includes(fileName)) return false;
        images.push(fileName);
        setCellImages(cell, images);
        return true;
    }

    function removeImageFromCell(cell, fileName) {
        if (!cell || !fileName) return false;
        const images = getCellImages(cell);
        const idx = images.indexOf(fileName);
        if (idx < 0) return false;
        images.splice(idx, 1);
        setCellImages(cell, images);
        return true;
    }

    function isVideoUrl(url) {
        if (!url || typeof url !== 'string') return false;
        return !!url.match(/\.(mp4|webm)(\?|#|$)/i);
    }

    function resolveThumbToOriginal(fileName) {
        if (!fileName || typeof fileName !== 'string') return fileName;

        const vm = fileName.match(/^(.+)_(mp4|webm)_thum\.png$/i);
        if (vm) return `${vm[1]}.${vm[2].toLowerCase()}`;

        if (fileName.endsWith('_img_thum.png')) {
            if (window.GicApi?.resolveOriginalFileName) {
                const orig = window.GicApi.resolveOriginalFileName(fileName);
                if (orig) return orig;
            }
            return fileName.slice(0, -'_img_thum.png'.length) + '.png';
        }

        return fileName;
    }

    async function attachVideoBadge(parentEl, isVideo, fileName, charName) {
        if (!parentEl) return;

        let shouldShow = !!isVideo;

        if (!shouldShow && fileName && charName && /\.(gif|png)$/i.test(fileName)) {
            try {
                if (window.GicApi?.isAnimatedImage) {
                    shouldShow = await window.GicApi.isAnimatedImage(fileName, charName);
                }
            } catch (e) { /* ignore */ }
        }

        const existing = parentEl.querySelectorAll(':scope > .stj-video-badge');

        if (shouldShow) {
            if (existing.length === 1) return;
            existing.forEach(el => el.remove());

            const cs = window.getComputedStyle(parentEl);
            if (cs.position === 'static') {
                parentEl.style.setProperty('position', 'relative', 'important');
            }

            const badge = document.createElement('div');
            badge.className = 'stj-video-badge';
            badge.textContent = '🎬';
            parentEl.appendChild(badge);
        } else if (existing.length > 0) {
            existing.forEach(el => el.remove());
        }
    }

    function getSTContext() {
        if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
            return window.SillyTavern.getContext();
        }
        return null;
    }

    function getExtensionSettings() {
        const context = getSTContext();
        if (!context || !context.extensionSettings) return {};
        if (!context.extensionSettings[MODULE_NAME]) context.extensionSettings[MODULE_NAME] = {};
        return context.extensionSettings[MODULE_NAME];
    }

    function persistSettings() {
        const context = getSTContext();
        if (context && typeof context.saveSettingsDebounced === 'function') context.saveSettingsDebounced();
    }

    function detectCharacterNameFromDOM() {
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            if (char?.name) return char.name;
        } catch (e) { /* ignore */ }

        const nameHolder = document.querySelector('#character_name_holder');
        if (nameHolder) {
            const t = (nameHolder.textContent || '').trim();
            if (t) return t;
        }

        const greetingMessage = document.querySelector('.mes[mesid="0"][is_user="false"]');
        if (greetingMessage) {
            const t = (greetingMessage.getAttribute('ch_name') || '').trim();
            if (t) return t;
        }

        return null;
    }

    function videoFileToThumbName(videoFileName) {
        if (!videoFileName || typeof videoFileName !== 'string') return null;
        const m = videoFileName.match(/^(.+)\.(mp4|webm)$/i);
        if (!m) return null;
        return `${m[1]}_${m[2].toLowerCase()}${THUMB_SUFFIX}`;
    }

    async function stjCheckThumbExists(thumbUrl) {
        const c = _stjThumbExistCache.get(thumbUrl);
        if (c && Date.now() - c.ts < THUMB_EXIST_CACHE_TTL_MS) return c.exists;
        let exists = false;
        try {
            const resp = await fetch(thumbUrl, { method: 'HEAD' });
            if (resp.ok) {
                const ct = (resp.headers.get('content-type') || '').toLowerCase();
                exists = !ct.includes('text/html');
            }
        } catch (e) { /* ignore */ }
        _stjThumbExistCache.set(thumbUrl, { exists, ts: Date.now() });
        return exists;
    }

    async function ensureThumbForEditor(videoFileName, charName) {
        if (!videoFileName || !charName) return null;
        if (window.GicApi?.ensureThumbnailForVideo) {
            try {
                const url = await window.GicApi.ensureThumbnailForVideo(videoFileName, charName);
                if (url) return url;
            } catch (e) { /* fall through */ }
        }
        const key = `${charName}:${videoFileName}`;
        if (_stjThumbUrlCache.has(key)) return _stjThumbUrlCache.get(key);

        const thumbName = videoFileToThumbName(videoFileName);
        if (!thumbName) return null;
        const thumbUrl = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(thumbName);
        if (await stjCheckThumbExists(thumbUrl)) {
            _stjThumbUrlCache.set(key, thumbUrl);
            return thumbUrl;
        }
        _stjThumbUrlCache.set(key, null);
        return null;
    }

function getCharacterWorldInfoName() {
    // 1. LorebookExpansion の getChoicesWorldName を優先（キャラ紐付け + 現在選択中）
    if (window.LorebookExpansion?.getChoicesWorldName) {
        const wiName = window.LorebookExpansion.getChoicesWorldName();
        if (wiName) {
            console.log(`[STJ Editor] ✅ getChoicesWorldName から取得: "${wiName}"`);
            return wiName;
        }
    }
    
    // 2. ST Context から直接取得
    const ctx = getSTContext();
    if (ctx) {
        let char = null;
        if (ctx.characters && ctx.characterId !== undefined && ctx.characterId !== null) {
            char = ctx.characters[ctx.characterId];
        }
        if (!char && ctx.character) char = ctx.character;
        
        if (char) {
            const fromExt = char.data?.extensions?.world;
            if (fromExt && typeof fromExt === 'string' && fromExt.trim()) {
                console.log(`[STJ Editor] ✅ char.data.extensions.world から取得: "${fromExt.trim()}"`);
                return fromExt.trim();
            }
            const fromData = char.data?.world;
            if (fromData && typeof fromData === 'string' && fromData.trim()) {
                console.log(`[STJ Editor] ✅ char.data.world から取得: "${fromData.trim()}"`);
                return fromData.trim();
            }
        }
    }
    
    // 3. LorebookExpansion の getCurrentWorldName (DOM から取得)
    if (window.LorebookExpansion?.getCurrentWorldName) {
        const currentWi = window.LorebookExpansion.getCurrentWorldName();
        if (currentWi) {
            console.log(`[STJ Editor] ✅ getCurrentWorldName から取得: "${currentWi}"`);
            return currentWi;
        }
    }
    
    console.warn('[STJ Editor] ❌ getCharacterWorldInfoName: ワールド名を特定できませんでした');
    return null;
}

// 1. 内部形式を SillyTavern エクスポート形式に変換する関数を追加
function convertToExportFormat(entries) {
    if (!entries || typeof entries !== 'object') return [];
    
    // position の数値から文字列への変換マップ (SillyTavern 仕様)
    const positionMap = {
        0: 'before_char',
        1: 'after_char',
        2: 'before_example',
        3: 'after_example',
        4: 'author_note',
        5: 'in_depth_prompt'
    };

    return Object.values(entries).map(entry => {
        // keys の正規化
        let keys = [];
        if (Array.isArray(entry.keys)) keys = entry.keys;
        else if (Array.isArray(entry.key)) keys = entry.key;
        else if (typeof entry.keys === 'string') keys = [entry.keys];
        else if (typeof entry.key === 'string') keys = [entry.key];

        // secondary_keys の正規化
        let secondaryKeys = [];
        if (Array.isArray(entry.keysecondary)) secondaryKeys = entry.keysecondary;
        else if (Array.isArray(entry.secondary_keys)) secondaryKeys = entry.secondary_keys;

        // position の変換
        let position = 'after_char';
        if (typeof entry.position === 'number') {
            position = positionMap[entry.position] || 'after_char';
        } else if (typeof entry.position === 'string') {
            position = entry.position;
        }

        // enabled の変換 (disable の反転)
        const enabled = entry.disable !== undefined ? !entry.disable : (entry.enabled !== undefined ? entry.enabled : true);
        
        // insertion_order の変換 (order から)
        const insertionOrder = entry.order !== undefined ? entry.order : (entry.insertion_order !== undefined ? entry.insertion_order : 100);

        return {
            id: entry.uid !== undefined ? entry.uid : (entry.id !== undefined ? entry.id : 0),
            keys: keys,
            secondary_keys: secondaryKeys,
            comment: entry.comment || '',
            content: entry.content || '',
            constant: entry.constant !== undefined ? entry.constant : false,
            selective: entry.selective !== undefined ? entry.selective : false,
            insertion_order: insertionOrder,
            enabled: enabled,
            position: position,
            use_regex: entry.use_regex !== undefined ? entry.use_regex : (entry.useRegex !== undefined ? entry.useRegex : false),
            extensions: entry.extensions || {}
        };
    }).sort((a, b) => a.id - b.id); // id でソートして安定させる
}

// 2. ロアブックエントリ取得関数の強化（fetch 優先 + 詳細ログ）
async function loadWorldInfoEntries(worldName) {
    if (!worldName) {
        console.warn('[STJ Editor] ❌ loadWorldInfoEntries: worldName が指定されていません');
        return null;
    }
    
    // 1. fetch を最優先で試行（サーバー上の最新ファイルを直接取得）
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const ctx = getSTContext();
            const headers = (ctx && typeof ctx.getRequestHeaders === 'function')
                ? ctx.getRequestHeaders()
                : { 'Content-Type': 'application/json' };
            
            console.log(`[STJ Editor] 🔍 fetch 試行 ${attempt}/2: /api/worldinfo/get (name="${worldName}")`);
            const resp = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name: worldName }),
                cache: 'no-store',
            });
            
            if (resp.ok) {
                const data = await resp.json();
                if (data && data.entries && Object.keys(data.entries).length > 0) {
                    console.log(`[STJ Editor] ✅ fetch からロアブックエントリを取得: ${Object.keys(data.entries).length} 件`);
                    return data.entries;
                } else {
                    console.warn(`[STJ Editor] ⚠️ fetch は成功したが entries が空または不正:`, data);
                }
            } else {
                console.warn(`[STJ Editor] ⚠️ fetch 失敗: HTTP ${resp.status}`);
            }
        } catch (err) {
            console.warn(`[STJ Editor] ⚠️ fetch 試行 ${attempt}/2 例外:`, err);
        }
        if (attempt < 2) await new Promise(r => setTimeout(r, 100));
    }

    // 2. fetch が失敗した場合のみ、LorebookExpansion のキャッシュを利用
    if (window.LorebookExpansion?.loadWorldInfoEntriesByName) {
        try {
            console.log(`[STJ Editor] 🔍 LorebookExpansion.loadWorldInfoEntriesByName を試行`);
            const entries = await window.LorebookExpansion.loadWorldInfoEntriesByName(worldName);
            if (entries && typeof entries === 'object' && Object.keys(entries).length > 0) {
                console.log(`[STJ Editor] ✅ LorebookExpansion からロアブックエントリを取得: ${Object.keys(entries).length} 件`);
                return entries;
            }
        } catch (err) {
            console.warn(`[STJ Editor] ⚠️ LorebookExpansion.loadWorldInfoEntriesByName 例外:`, err);
        }
    }

    console.warn(`[STJ Editor] ❌ ロアブック "${worldName}" のエントリを全経路で取得できませんでした`);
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

    function isValidKeywordKey(key, validKeywords) {
        const trimmed = String(key ?? '').trim();
        if (!trimmed) return false;
        const parts = trimmed.split(',').map(part => part.trim()).filter(Boolean);
        return parts.length > 0
            ? parts.some(part => validKeywords.has(part))
            : validKeywords.has(trimmed);
    }

    function getLexDataFor(worldName, uid, entry) {
        if (window.LorebookExpansion?.getDataFor) {
            try {
                const data = window.LorebookExpansion.getDataFor(worldName, uid, entry);
                if (data && Array.isArray(data.choices)) {
                    return {
                        img_prompt: typeof data.img_prompt === 'string' ? data.img_prompt : '',
                        choices: data.choices.map(c => normalizeChoiceItem(c)).filter(Boolean),
                    };
                }
            } catch (e) { /* ignore */ }
        }
        const ext = entry && entry.extensions && entry.extensions.lorebook_expansion;
        if (ext && typeof ext === 'object') {
            return {
                img_prompt: typeof ext.img_prompt === 'string' ? ext.img_prompt : '',
                choices: Array.isArray(ext.choices)
                    ? ext.choices.map(c => normalizeChoiceItem(c)).filter(Boolean)
                    : [],
            };
        }
        return { img_prompt: '', choices: [] };
    }

    function findEntryByKeyword(entries, kw) {
        if (!entries || !kw) return null;
        const list = Array.isArray(entries) ? entries : Object.values(entries);
        const target = String(kw).trim();
        if (!target) return null;

        for (const entry of list) {
            if (!entry) continue;
            if (getEntryKeyword(entry) === target) return entry;
        }

        for (const entry of list) {
            if (!entry) continue;
            const keys = getEntryKeys(entry);
            for (const k of keys) {
                if (String(k).trim() === target) return entry;
            }
        }

        return _stjFindEntryByKeywordLoose(list, target);
    }

    function escapeCssAttrValue(val) {
        if (window.CSS && typeof window.CSS.escape === 'function') {
            return window.CSS.escape(String(val));
        }
        return String(val).replace(/["\\]/g, '\\$&');
    }

    function findSourceWorldEntryEl(entries, targetEntry, kw) {
        const popup = document.getElementById('world_popup');
        if (!popup) return null;

        if (targetEntry && targetEntry.uid !== undefined && targetEntry.uid !== null) {
            const byUid = popup.querySelector(`.world_entry[uid="${escapeCssAttrValue(targetEntry.uid)}"]`);
            if (byUid) return byUid;
        }

        const targetKw = String(kw || '').trim();
        if (!targetKw) return null;

        for (const el of popup.querySelectorAll('.world_entry[uid]')) {
            const uid = el.getAttribute('uid');
            const entry = entries ? entries[uid] : null;
            if (entry && getEntryKeyword(entry) === targetKw) return el;

            const commentInput = el.querySelector(
                'input[name="comment"], textarea[name="comment"], .world_entry_comment input, .world_entry_comment textarea'
            );
            if (commentInput && (commentInput.value || '').trim() === targetKw) return el;
        }
        return null;
    }

    function collapseLbeExtrasPanel(clonedEl) {
        if (!clonedEl) return;

        clonedEl.classList.add('lbe-extras-collapsed');
        clonedEl.querySelectorAll('.lbe-extras-toggle').forEach((toggle) => {
            toggle.classList.remove('open', 'expanded');
            toggle.classList.add('lbe-extras-collapsed', 'collapsed');
            const icon = toggle.querySelector('.lbe-extras-icon, i');
            if (icon) {
                icon.classList.remove('up', 'fa-circle-chevron-up', 'fa-chevron-up', 'fa-caret-up');
                icon.classList.add('down', 'fa-circle-chevron-down');
            }
        });

        clonedEl.querySelectorAll('.lbe-extras-panel').forEach((panel) => {
            panel.classList.remove('open', 'expanded');
            panel.classList.add('lbe-extras-collapsed', 'collapsed');
            panel.style.setProperty('display', 'none', 'important');
        });
    }

    function expandClonedEntryPanels(clonedEl) {
        if (!clonedEl) return;

        if (!clonedEl.dataset.stjSavedClasses) {
            clonedEl.dataset.stjSavedClasses = clonedEl.className;
        }
        clonedEl.classList.add('stj-modal-expanded-entry');
    }

    function cleanupEntryModalState(el) {
        if (!el) return;
        el.classList.remove('stj-modal-expanded-entry');
        if (el.dataset.stjSavedClasses !== undefined) {
            el.className = el.dataset.stjSavedClasses;
            delete el.dataset.stjSavedClasses;
        }
        const toggle = el.querySelector('.inline-drawer-toggle');
        const content = el.querySelector('.inline-drawer-content');
        if (toggle && toggle.classList.contains('up')) {
            toggle.classList.remove('up', 'fa-circle-chevron-up');
            toggle.classList.add('down', 'fa-circle-chevron-down');
        }
        if (content) {
            content.style.display = 'none';
        }
    }

    async function ensureSourceEntryExpanded(sourceEl) {
        if (!sourceEl) return;
        const toggle = sourceEl.querySelector('.inline-drawer-toggle');
        const content = sourceEl.querySelector('.inline-drawer-content');
        const isClosed =
            (toggle && toggle.classList.contains('down')) ||
            !content ||
            content.style.display === 'none' ||
            content.children.length === 0;

        if (isClosed && toggle) {
            toggle.click();
            await new Promise((r) => setTimeout(r, 80));
        }
    }

    function isCellModalCancelBlockingSave() {
        return !_cellModalIsApplying && document.body.classList.contains('stj-cell-modal-editing');
    }
    
    let _worldInfoSaveTimer = null;
    let _stjLorebookSyncGeneration = 0;
    
    async function persistWorldInfo(sourceEl) {
        try {
            const ctx = getSTContext();
            const worldName = getCharacterWorldInfoName();
            if (!worldName) return false;

            if (typeof window.saveWorldInfo === 'function') {
                await window.saveWorldInfo(worldName, null, true);
            } else if (ctx && typeof ctx.saveWorldInfo === 'function') {
                await ctx.saveWorldInfo(worldName);
            }

            if (window.LorebookExpansion?.clearWorldInfoEntriesCache) {
                window.LorebookExpansion.clearWorldInfoEntriesCache(worldName);
            }
            if (ctx?.eventSource && ctx?.eventTypes?.WORLDINFO_UPDATED) {
                const uid = sourceEl?.getAttribute?.('uid');
                ctx.eventSource.emit(ctx.eventTypes.WORLDINFO_UPDATED, worldName, uid);
            }
            return true;
        } catch (err) {
            console.warn('[STJ Editor] ロアブック保存エラー:', err);
            return false;
        }
    }

    function scheduleWorldInfoPersist(sourceEl) {
        if (isCellModalCancelBlockingSave()) {
            _cellModalHasPendingChanges = true;
            return;
        }
        if (_worldInfoSaveTimer) clearTimeout(_worldInfoSaveTimer);
        _worldInfoSaveTimer = setTimeout(() => {
            _worldInfoSaveTimer = null;
            persistWorldInfo(sourceEl);
        }, 250);
    }

    async function flushWorldInfoPersist(sourceEl) {
        if (_worldInfoSaveTimer) {
            clearTimeout(_worldInfoSaveTimer);
            _worldInfoSaveTimer = null;
        }
        return persistWorldInfo(sourceEl);
    }

    function revertCellModalChangesOnCancel(modal, cell) {
        if (_autoSaveTimer) {
            clearTimeout(_autoSaveTimer);
            _autoSaveTimer = null;
        }
        if (_worldInfoSaveTimer) {
            clearTimeout(_worldInfoSaveTimer);
            _worldInfoSaveTimer = null;
        }
    
        restoreFullCellModalState(modal, cell, _cellModalSavedLexSnapshot);
    
        if (cell) {
            if (!cell.classList.contains('stj-special-item')) {
                setCellKeyword(cell, modalOriginalKeyword);
            }
            setCellImages(cell, modalOriginalImages);
            updateCellPreview(cell);
        }
    
        _cellModalHasPendingChanges = false;
    }
    
    // ============================================================
    // ★ 特殊プレビュー（「デフォルト表示」「サムネイル表示」）と「他セル」の復元・配置
    // ============================================================
    function restoreSpecialPreviewsToOrigin() {
        document.querySelectorAll('.stj-special-pair[data-stj-moved-pair="1"]').forEach((pair) => {
            Array.from(pair.children).forEach((child) => {
                const origParentId = child.dataset?.stjOrigParentId;
                const origIndex = parseInt(child.dataset?.stjOrigIndex || '-1', 10);
                const origParent = origParentId ? document.getElementById(origParentId) : null;
                if (origParent) {
                    if (origIndex >= 0 && origIndex < origParent.children.length) {
                        origParent.insertBefore(child, origParent.children[origIndex]);
                    } else {
                        origParent.appendChild(child);
                    }
                }
                child.style.position = child.dataset?.stjOrigPosition || '';
                child.style.left = child.dataset?.stjOrigLeft || '';
                child.style.top = child.dataset?.stjOrigTop || '';
                child.style.width = child.dataset?.stjOrigWidth || '';
                child.style.height = child.dataset?.stjOrigHeight || '';
            });
            pair.remove();
        });
        document.querySelectorAll('.stj-tree-top-left-modes, .stj-tree-bottom-left-other, .stj-standalone-cell-item').forEach((box) => {
            box.remove();
        });
    }

    function arrangeTreeControlsAndCompress(containerEl) {
        if (!containerEl || !containerEl.classList.contains('stj-tree-mode')) return;

        const roots = [
            containerEl.closest('.stj-modal, #stj_editor_modal, #stj_export_modal, .popup, dialog'),
            document.body,
        ].filter(Boolean);

        // 1. 操作方法説明（.stj-info-panel）を非表示化
        roots.forEach((root) => {
            root.querySelectorAll('.stj-info-panel').forEach((panel) => {
                panel.style.setProperty('display', 'none', 'important');
            });
        });

        const scale = getTreeScale(containerEl);
        // ツリーセルの実最下端を算出（「他セル」や「左上プレビュー」は除外）
        let treeActualBottom = 0;
        containerEl.querySelectorAll(':scope > .stj-keyword-item').forEach((node) => {
            if (node.dataset.stjIsStandaloneCell === '1') return;
            const t = parseFloat(node.style.top) || 0;
            const h = parseFloat(node.style.height) || (STJ_TREE_CELL_H * scale);
            if (t + h > treeActualBottom) treeActualBottom = t + h;
        });
        if (treeActualBottom <= 0) {
            treeActualBottom = parseFloat(containerEl.dataset.stjTreeBottom || '0') || (120 * scale);
        }
 
        const gap = Math.ceil(16 * scale);
        const neededH = Math.max(Math.ceil(120 * scale), Math.ceil(treeActualBottom + gap));

        containerEl.style.setProperty('min-height', `${neededH}px`);
        containerEl.style.setProperty('height', `${neededH}px`);
    }

    function getTreeScale(containerEl) {
        if (!containerEl) return 1;
        const raw = (getComputedStyle(containerEl).getPropertyValue('--exp-scale')
            || getComputedStyle(document.documentElement).getPropertyValue('--exp-scale')
            || '').trim();
        const parsed = parseFloat(raw);
        if (Number.isFinite(parsed) && parsed > 0) {
            return parsed;
        }
        if (typeof window !== 'undefined' && window.innerWidth > 0) {
            const ratio = window.innerWidth / 1920;
            return ratio > 0 ? ratio : 1;
        }
        return 1;
    }

    function setupTreeHorizontalScrollbar(container, scrollbar) {
        const syncScrollLeft = (source, target) => {
            if (source.scrollLeft !== target.scrollLeft) {
                target.scrollLeft = source.scrollLeft;
            }
        };
        if (scrollbar.dataset.stjScrollSynced !== '1') {
            scrollbar.dataset.stjScrollSynced = '1';
            scrollbar.addEventListener('scroll', () => syncScrollLeft(scrollbar, container), { passive: true });
        }
        if (container.dataset.stjHorizontalScrollSynced === '1') return;
        container.dataset.stjHorizontalScrollSynced = '1';
        container.addEventListener('scroll', () => {
            const currentScrollbar = container.querySelector(':scope > .stj-tree-horizontal-scrollbar');
            if (currentScrollbar) syncScrollLeft(container, currentScrollbar);
        }, { passive: true });
    }

    function ensureTreeHorizontalScrollbar(container) {
        if (!container?.classList.contains('stj-tree-mode')) return null;
        let scrollbar = container.querySelector(':scope > .stj-tree-horizontal-scrollbar');
        if (!scrollbar) {
            scrollbar = document.createElement('div');
            scrollbar.classList.add('stj-tree-horizontal-scrollbar');
            const content = document.createElement('div');
            content.classList.add('stj-tree-horizontal-scrollbar-content');
            scrollbar.appendChild(content);
            container.insertBefore(scrollbar, container.firstChild);
        }
        setupTreeHorizontalScrollbar(container, scrollbar);
        return scrollbar;
    }

    function positionTreeHorizontalScrollbar(container, scrollbar) {
        const rect = container.getBoundingClientRect();
        const parentRect = container.parentElement?.getBoundingClientRect();
        const left = Math.max(0, parentRect ? Math.max(rect.left, parentRect.left) : rect.left);
        const right = parentRect ? Math.min(rect.right, parentRect.right) : rect.right;
        const visibleWidth = Math.max(0, right - left);
        const width = visibleWidth > 0 ? Math.min(container.clientWidth, visibleWidth) : container.clientWidth;
        const headerRect = document.getElementById('stj_top_header_bar')?.getBoundingClientRect();
        const testSectionRect = document.getElementById('stj_test_section')?.getBoundingClientRect();
        const treeTop = Math.max(0, rect.top) + 11;
        const scrollbarHeight = scrollbar.offsetHeight || 16;
        const headerBottom = headerRect?.bottom || 0;
        let top = Math.max(treeTop, headerBottom + 1);
        if (testSectionRect
            && top < testSectionRect.bottom
            && top + scrollbarHeight > testSectionRect.top) {
            top = Math.max(top, testSectionRect.bottom + 1);
        }
        scrollbar.style.top = `${top}px`;
        scrollbar.style.left = `${left}px`;
        scrollbar.style.width = `${width}px`;
    }

    function updateTreeHorizontalScrollbar(container) {
        if (typeof document !== 'undefined' &&
            (document.body?.classList.contains('stj-cell-modal-active') ||
             document.body?.classList.contains('stj-cell-modal-editing'))) return;
        const scrollbar = ensureTreeHorizontalScrollbar(container);
        if (!scrollbar || !container.clientWidth) return;
        const content = scrollbar.querySelector('.stj-tree-horizontal-scrollbar-content');
        if (!content) return;
        const viewportWidth = container.clientWidth;
        scrollbar.style.display = 'none';
        content.style.width = '0px';
        const contentWidth = container.scrollWidth;
        content.style.width = `${contentWidth}px`;
        const hasOverflow = contentWidth > viewportWidth + 1;
        scrollbar.style.display = hasOverflow ? 'block' : 'none';
        if (hasOverflow) {
            positionTreeHorizontalScrollbar(container, scrollbar);
            scrollbar.scrollLeft = container.scrollLeft;
        }
    }

    function scheduleTreeHorizontalScrollbarUpdate(container) {
        if (!container?.classList.contains('stj-tree-mode')) return;
        requestAnimationFrame(() => {
            requestAnimationFrame(() => updateTreeHorizontalScrollbar(container));
        });
    }

    function applyTreeScaleToContainer(containerEl) {
        if (!containerEl || !containerEl.classList.contains('stj-tree-mode')) return 1;
        const scale = getTreeScale(containerEl);
        containerEl.style.setProperty('--stj-tree-scale', String(scale));

        const minW = parseFloat(containerEl.style.minWidth);
        const minH = parseFloat(containerEl.style.minHeight);
        if (Number.isFinite(minW) && !containerEl.dataset.stjBaseMinW) {
            containerEl.dataset.stjBaseMinW = String(minW);
        }
        if (Number.isFinite(minH) && !containerEl.dataset.stjBaseMinH) {
            containerEl.dataset.stjBaseMinH = String(minH);
        }
        if (containerEl.dataset.stjBaseMinW) {
            containerEl.style.minWidth = `${parseFloat(containerEl.dataset.stjBaseMinW) * scale}px`;
        }
        if (containerEl.dataset.stjBaseMinH) {
            containerEl.style.minHeight = `${parseFloat(containerEl.dataset.stjBaseMinH) * scale}px`;
        }

        let maxBottom = 0;
        let maxRight = 0;
        const displayFontPx = `${(13 * scale).toFixed(2)}px`;
        const itemFontPx = `${(14 * scale).toFixed(2)}px`;

        containerEl.querySelectorAll('.stj-keyword-item').forEach((item) => {
            if (item.dataset.stjIsStandaloneCell === '1' || item.closest('.stj-horizontal-panel-body')) {
                if (item.dataset.stjIsStandaloneCell === '1') {
                    item.style.setProperty('display', 'none', 'important');
                }
                return;
            }
            const isOther = item.dataset.stjIsOtherCell === '1' || Boolean(item.closest('.stj-tree-bottom-left-other'));
            const left = parseFloat(item.style.left);
            const top = parseFloat(item.style.top);
            const width = parseFloat(item.style.width);
            const height = parseFloat(item.style.height);
            let nextLeft = left;
            let nextTop = top;
            let nextWidth = width;
            let nextHeight = height;

            if (isOther) {
                if (!item.dataset.stjBaseWidth) item.dataset.stjBaseWidth = String(STJ_TREE_CELL_W);
                if (!item.dataset.stjBaseHeight) item.dataset.stjBaseHeight = String(STJ_TREE_CELL_H);
                nextWidth = parseFloat(item.dataset.stjBaseWidth) * scale;
                nextHeight = parseFloat(item.dataset.stjBaseHeight) * scale;
                item.style.setProperty('position', 'relative', 'important');
                item.style.setProperty('left', 'auto', 'important');
                item.style.setProperty('top', 'auto', 'important');
                item.style.width = `${nextWidth}px`;
                item.style.height = `${nextHeight}px`;
            } else {
                if (Number.isFinite(left)) {
                    if (!item.dataset.stjBaseLeft) item.dataset.stjBaseLeft = String(left);
                    nextLeft = parseFloat(item.dataset.stjBaseLeft) * scale;
                    item.style.left = `${nextLeft}px`;
                }
                if (Number.isFinite(top)) {
                    if (!item.dataset.stjBaseTop) item.dataset.stjBaseTop = String(top);
                    nextTop = parseFloat(item.dataset.stjBaseTop) * scale;
                    item.style.top = `${nextTop}px`;
                }
                if (Number.isFinite(width)) {
                    if (!item.dataset.stjBaseWidth) item.dataset.stjBaseWidth = String(width);
                    nextWidth = parseFloat(item.dataset.stjBaseWidth) * scale;
                    item.style.width = `${nextWidth}px`;
                }
                if (Number.isFinite(height)) {
                    if (!item.dataset.stjBaseHeight) item.dataset.stjBaseHeight = String(height);
                    nextHeight = parseFloat(item.dataset.stjBaseHeight) * scale;
                    item.style.height = `${nextHeight}px`;
                }
            }
            item.style.setProperty('font-size', itemFontPx, 'important');

            const previewEl = item.querySelector('.stj-image-preview');
            if (previewEl && Number.isFinite(nextHeight)) {
                const labelReserve = Math.round(34 * scale);
                previewEl.style.height = `${Math.max(40, nextHeight - labelReserve)}px`;
            }

            item.querySelectorAll('.stj-keyword-display, .stj-preview-text').forEach((txtEl) => {
                txtEl.style.setProperty('font-size', displayFontPx, 'important');
                txtEl.style.setProperty('line-height', '1.25', 'important');
            });

            if (!isOther) {
                if (Number.isFinite(nextLeft) && Number.isFinite(nextWidth)) {
                    maxRight = Math.max(maxRight, nextLeft + nextWidth);
                }
                if (Number.isFinite(nextTop) && Number.isFinite(nextHeight)) {
                    maxBottom = Math.max(maxBottom, nextTop + nextHeight);
                }
            }
        });

        const svg = containerEl.querySelector('.stj-tree-svg');
        if (svg) {
            const svgW = parseFloat(svg.getAttribute('width') || svg.style.width);
            const svgH = parseFloat(svg.getAttribute('height') || svg.style.height);
            if (Number.isFinite(svgW) && !svg.dataset.stjBaseW) svg.dataset.stjBaseW = String(svgW);
            if (Number.isFinite(svgH) && !svg.dataset.stjBaseH) svg.dataset.stjBaseH = String(svgH);
            const nextW = svg.dataset.stjBaseW ? parseFloat(svg.dataset.stjBaseW) * scale : svgW;
            const nextH = svg.dataset.stjBaseH ? parseFloat(svg.dataset.stjBaseH) * scale : svgH;
            if (Number.isFinite(nextW)) {
                svg.setAttribute('width', String(nextW));
                svg.style.width = `${nextW}px`;
                maxRight = Math.max(maxRight, nextW);
            }
            if (Number.isFinite(nextH)) {
                svg.setAttribute('height', String(nextH));
                svg.style.height = `${nextH}px`;
                maxBottom = Math.max(maxBottom, nextH);
            }
            svg.querySelectorAll('rect').forEach((rectEl) => {
                for (const attr of ['x', 'y', 'width', 'height']) {
                    const baseKey = `stjBase${attr[0].toUpperCase()}${attr.slice(1)}`;
                    const value = rectEl.getAttribute(attr);
                    if (value === null) continue;
                    if (!rectEl.dataset[baseKey]) rectEl.dataset[baseKey] = value;
                    const baseValue = parseFloat(rectEl.dataset[baseKey]);
                    if (Number.isFinite(baseValue)) rectEl.setAttribute(attr, String(baseValue * scale));
                }
                const strokeWidth = parseFloat(rectEl.getAttribute('stroke-width') || '0');
                if (Number.isFinite(strokeWidth)) {
                    if (!rectEl.dataset.stjBaseStrokeWidth) rectEl.dataset.stjBaseStrokeWidth = String(strokeWidth);
                    const baseStrokeWidth = parseFloat(rectEl.dataset.stjBaseStrokeWidth);
                    if (Number.isFinite(baseStrokeWidth)) rectEl.setAttribute('stroke-width', String(baseStrokeWidth * scale));
                }
            });
            svg.querySelectorAll('path').forEach((pathEl) => {
                const d = pathEl.getAttribute('d');
                if (!d) return;
                if (!pathEl.dataset.stjBaseD) {
                    pathEl.dataset.stjBaseD = d;
                }
                const scaledD = pathEl.dataset.stjBaseD.replace(/-?\d+(?:\.\d+)?/g, (num) => String(parseFloat(num) * scale));
                pathEl.setAttribute('d', scaledD);
                pathEl.setAttribute('stroke-width', String(4 * scale));
            });
            svg.querySelectorAll('line.stj-reverse-connection-line').forEach((lineEl) => {
                for (const attr of ['x1', 'y1', 'x2', 'y2']) {
                    const baseKey = `stjBase${attr[0].toUpperCase()}${attr.slice(1)}`;
                    const value = lineEl.getAttribute(attr);
                    if (value === null) continue;
                    if (!lineEl.dataset[baseKey]) lineEl.dataset[baseKey] = value;
                    const baseValue = parseFloat(lineEl.dataset[baseKey]);
                    if (Number.isFinite(baseValue)) lineEl.setAttribute(attr, String(baseValue * scale));
                }
                const strokeWidth = parseFloat(lineEl.getAttribute('stroke-width') || '0');
                if (Number.isFinite(strokeWidth)) {
                    if (!lineEl.dataset.stjBaseStrokeWidth) lineEl.dataset.stjBaseStrokeWidth = String(strokeWidth);
                    const baseStrokeWidth = parseFloat(lineEl.dataset.stjBaseStrokeWidth);
                    if (Number.isFinite(baseStrokeWidth)) lineEl.setAttribute('stroke-width', String(baseStrokeWidth * scale));
                }
            });
            svg.querySelectorAll('polygon').forEach((polyEl) => {
                const pts = polyEl.getAttribute('points');
                if (!pts) return;
                if (!polyEl.dataset.stjBasePoints) {
                    polyEl.dataset.stjBasePoints = pts;
                }
                const scaledPts = polyEl.dataset.stjBasePoints.replace(/-?\d+(?:\.\d+)?/g, (num) => String(parseFloat(num) * scale));
                polyEl.setAttribute('points', scaledPts);
            });
        }

        if (maxBottom > 0) {
            containerEl.dataset.stjTreeBottom = String(maxBottom);
        }

        arrangeTreeControlsAndCompress(containerEl);
 
        const edgePad = Math.ceil(40 * scale);
        const finalW = maxRight > 0
            ? Math.max(Math.ceil(200 * scale), Math.ceil(maxRight + edgePad))
            : Math.ceil(300 * scale);
        if (finalW !== null) {
            containerEl.style.minWidth = `${finalW}px`;
            containerEl.style.width = `${finalW}px`;
        }
 
        let parent = containerEl.parentElement;
        for (let depth = 0; depth < 8 && parent && parent !== document.body && parent !== document.documentElement; depth++, parent = parent.parentElement) {
            const pStyle = getComputedStyle(parent);
            if (pStyle.maxHeight && pStyle.maxHeight !== 'none') {
                parent.style.maxHeight = 'none';
            }
            if (pStyle.overflowY === 'hidden') {
                parent.style.overflowY = 'auto';
            }
            if (pStyle.minHeight && pStyle.minHeight !== '0px') {
                parent.style.minHeight = '0px';
            }
        }
 
        const areaPad = Math.ceil(20 * scale);
        const rawTreeBottom = maxBottom > 0 ? maxBottom : (120 * scale);
        containerEl.dataset.stjTreeBottom = String(Math.ceil(rawTreeBottom));
 
        arrangeTreeControlsAndCompress(containerEl);
 
        let contentBottom = rawTreeBottom;
        const bottomLeftBox = containerEl.querySelector('.stj-tree-bottom-left-other');
        if (bottomLeftBox) {
            const boxTop = parseFloat(bottomLeftBox.style.top) || 0;
            const boxH = bottomLeftBox.offsetHeight || 0;
            if (boxH > 0) {
                contentBottom = Math.max(contentBottom, boxTop + boxH);
            }
        }
        const topLeftBox = containerEl.querySelector('.stj-tree-top-left-modes');
        if (topLeftBox) {
            const tlTop = parseFloat(topLeftBox.style.top) || 0;
            const tlH = topLeftBox.offsetHeight || 0;
            if (tlH > 0) {
                contentBottom = Math.max(contentBottom, tlTop + tlH);
            }
        }
 
        const minNeededH = Math.max(Math.ceil(120 * scale), Math.ceil(contentBottom + areaPad));
        const baseMinH = Math.max(Math.ceil(100 * scale), Math.ceil(rawTreeBottom + areaPad));
        const baseMinW = Math.max(Math.ceil(180 * scale), Math.ceil(finalW - areaPad));

        containerEl.dataset.stjBaseMinW = String(baseMinW);
        containerEl.dataset.stjBaseMinH = String(baseMinH);
        containerEl.style.setProperty('min-width', `${finalW}px`);
        containerEl.style.setProperty('width', `${finalW}px`);
        containerEl.style.setProperty('min-height', `${minNeededH}px`);
        containerEl.style.setProperty('height', `${minNeededH}px`);

        containerEl.dataset.stjAppliedScale = String(scale);
        updateTreeHorizontalScrollbar(containerEl);
        return scale;
    }

    function syncAllTreeScales() {
        document.querySelectorAll('#stj_keywords_container.stj-tree-mode, .stj-grid-container.stj-tree-mode')
            .forEach((el) => applyTreeScaleToContainer(el));
    }

    if (typeof window !== 'undefined' && !window._stjTreeScaleWatcherInstalled) {
        window._stjTreeScaleWatcherInstalled = true;
        window.addEventListener('resize', () => {
            requestAnimationFrame(syncAllTreeScales);
        });
    }

    function restoreMountedWorldEntry(hostEl) {
        if (!hostEl) return;
        const movedEl = hostEl._movedEntryEl;
        const placeholder = hostEl._entryPlaceholder;
        if (movedEl && placeholder && placeholder.parentNode) {
            cleanupEntryModalState(movedEl);
            placeholder.parentNode.insertBefore(movedEl, placeholder);
            placeholder.remove();
            try {
                if (typeof window.saveSettingsDebounced === 'function') {
                    window.saveSettingsDebounced();
                }
            } catch (e) { /* ignore */ }
        } else if (placeholder && placeholder.parentNode) {
            placeholder.remove();
        }
        hostEl.innerHTML = '';
        hostEl.style.display = 'none';
        delete hostEl._sourceEntryEl;
        delete hostEl._movedEntryEl;
        delete hostEl._entryPlaceholder;
        delete hostEl._syncEntry;
    }

    async function mountWorldEntryInCellModal(cell) {
        const modal = currentCellModal;
        if (!modal || !cell) return;
        const hostEl = modal.querySelector('#stj_cell_modal_entry_host');
        if (!hostEl) return;

        restoreMountedWorldEntry(hostEl);

        if (cell.classList.contains('stj-special-item')) return;
        const cellUid = getCellUid(cell);
        const kw = getCellKeyword(cell).trim();
        if (!cellUid && !kw) return;

        const worldName = getCharacterWorldInfoName();
        if (!worldName) return;

        let entries = null;
        try {
            entries = await loadWorldInfoEntries(worldName);
        } catch (e) { return; }

        if (currentCellModal !== modal || currentModalCell !== cell) return;
        if (!entries) return;

        const list = Array.isArray(entries) ? entries : Object.values(entries);
        const targetEntry = (cellUid
            ? (entries[cellUid] || list.find(e => getEntryUid(e) === cellUid))
            : null) || findEntryByKeyword(entries, kw);
        if (!targetEntry) return;

        const sourceEl = findSourceWorldEntryEl(entries, targetEntry, kw);
        if (!sourceEl) return;

        await ensureSourceEntryExpanded(sourceEl);

        if (currentCellModal !== modal || currentModalCell !== cell) return;

        const placeholder = document.createComment('stj-world-entry-placeholder');
        if (sourceEl.parentNode) {
            sourceEl.parentNode.insertBefore(placeholder, sourceEl);
        }
        expandClonedEntryPanels(sourceEl);
        collapseLbeExtrasPanel(sourceEl);

        hostEl._sourceEntryEl = sourceEl;
        hostEl._movedEntryEl = sourceEl;
        hostEl._entryPlaceholder = placeholder;
        hostEl._syncEntry = () => scheduleWorldInfoPersist(sourceEl);
        hostEl.appendChild(sourceEl);
        hostEl.style.display = 'block';
        hostEl.style.height = '43%';

        if (window.LorebookExpansion?.forceInject) {
            await window.LorebookExpansion.forceInject().catch(() => {});
        }
        syncCellModalWildcardPlacement(modal);
    }

    function checkMediaExists(mediaUrl) {
        if (!mediaUrl || typeof mediaUrl !== 'string' || !mediaUrl.trim()) return Promise.resolve(false);
        const cleanUrl = mediaUrl.trim();
        if (mediaCache.has(cleanUrl)) {
            const cached = mediaCache.get(cleanUrl);
            if (cached.exists === true) return Promise.resolve(true);
            if (Date.now() - cached.timestamp < MEDIA_CACHE_FALSE_TTL_MS) return Promise.resolve(false);
            mediaCache.delete(cleanUrl);
        }
        return new Promise((resolve) => {
            let resolved = false;
            const finish = (exists) => {
                if (resolved) return;
                resolved = true;
                mediaCache.set(cleanUrl, { exists, timestamp: Date.now() });
                resolve(exists);
            };
            const timeout = setTimeout(() => finish(false), MEDIA_CHECK_TIMEOUT_MS);
            if (isVideoUrl(cleanUrl)) {
                const video = document.createElement('video');
                video.preload = 'metadata';
                video.onloadedmetadata = () => { clearTimeout(timeout); finish(true); };
                video.onerror = () => { clearTimeout(timeout); finish(false); };
                video.src = cleanUrl;
            } else {
                const img = new Image();
                img.onload = () => { clearTimeout(timeout); finish(true); };
                img.onerror = () => { clearTimeout(timeout); finish(false); };
                img.src = cleanUrl;
            }
        });
    }

    async function checkFileExistsOnServer(charName, fileName) {
        if (!charName || !fileName) return false;
        const path = `/user/images/${encodeURIComponent(charName)}/${encodeURIComponent(fileName)}`;
        try {
            const resp = await fetch(path, {
                method: 'HEAD',
                cache: 'no-store',
            });
            if (!resp.ok) return false;
            const ct = (resp.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('text/html')) return false;
            return true;
        } catch (e) {
            return false;
        }
    }

    async function detectImageExtension(charName, fileNameWithExt) {
        if (!charName || !fileNameWithExt) return null;
        const path = fileNameWithExt.startsWith('user/images/')
            ? fileNameWithExt
            : `user/images/${charName}/${fileNameWithExt}`;
        const exists = await checkMediaExists(path);
        return exists ? path : null;
    }

    function normalizeChoiceItem(item) {
        if (typeof item === 'string') {
            return item.trim();
        }
        if (item && typeof item === 'object') {
            const num = (item.id ?? item.number ?? item.code ?? '').toString().trim();
            const txt = (item.text ?? item.content ?? item.label ?? '').toString().trim();
            if (num && txt) {
                return txt.startsWith(num) ? txt : `${num}${txt}`;
            }
            return num || txt;
        }
        return '';
    }

    function extractChoiceTriggerText(choiceStr) {
        const str = String(choiceStr || '').trim();
        if (!str) return '';
        return str;
    }

    function extractFileNameFromPath(path) {
        if (!path || typeof path !== 'string') return '';
        if (path.startsWith('data:')) return '';
        const clean = path.split('?')[0].split('#')[0];
        const parts = clean.split('/');
        let name = parts[parts.length - 1];
        if (!name || name.startsWith('data:')) return '';
        if (!/\.(png|jpe?g|gif|webp|avif|bmp|mp4|webm)$/i.test(name)) return '';
        return name;
    }

    function parseImageNames(input) {
        if (!input) return [];
        return input.split(',').map(name => name.trim()).filter(name => name.length > 0);
    }

    function findImageMapInData(data) {
        if (data === null || typeof data !== 'object') return null;
        if (data.hasOwnProperty('image_display_extension')) {
            const potentialMap = data.image_display_extension;
            if (typeof potentialMap === 'object' && potentialMap !== null) return potentialMap;
        }
        for (const key in data) {
            if (data.hasOwnProperty(key)) {
                const result = findImageMapInData(data[key]);
                if (result !== null) return result;
            }
        }
        return null;
    }

    function getKnownCharacterNames() {
        try {
            const ctx = getSTContext();
            const chars = ctx?.characters || [];
            return chars.map(c => c?.name).filter(n => typeof n === 'string' && n);
        } catch (e) { return []; }
    }

    function isForeignImageFileName(fileName, currentCharName) {
        if (!fileName || !currentCharName) return false;
        if (fileName.startsWith(currentCharName + '_')) return false;
        const knownChars = getKnownCharacterNames();
        for (const other of knownChars) {
            if (other && other !== currentCharName && fileName.startsWith(other + '_')) {
                return true;
            }
        }
        return false;
    }

    function cleanForeignImageEntries(imageMap, charName) {
        if (!imageMap || typeof imageMap !== 'object' || !charName) return imageMap;

        if (isMigrationDoneForChar(charName)) {
            return imageMap;
        }

        const alreadyMigrated = false;

        let removed = 0;
        const cleaned = {};

        const processValue = (val) => {
            if (Array.isArray(val)) {
                const filtered = val.filter(p => {
                    if (typeof p !== 'string') return true;
                    const fn = extractFileNameFromPath(p);
                    if (!fn) return true;
                    if (isForeignImageFileName(fn, charName)) {
                        if (!alreadyMigrated) {
                            console.log(`[STJ Editor] 🧹 別キャラの画像エントリを除外: ${fn}`);
                        }
                        removed++;
                        return false;
                    }
                    return true;
                });
                if (filtered.length === 0) return [];
                return filtered.length === 1 ? filtered[0] : filtered;
            } else if (typeof val === 'string') {
                const fn = extractFileNameFromPath(val);
                if (fn && isForeignImageFileName(fn, charName)) {
                    if (!alreadyMigrated) {
                        console.log(`[STJ Editor] 🧹 別キャラの画像エントリを除外: ${fn}`);
                    }
                    removed++;
                    return [];
                }
                return val;
            }
            return val;
        };

        for (const [key, val] of Object.entries(imageMap)) {
            const result = processValue(val);
            if (result !== null) cleaned[key] = result;
        }

        if (removed > 0) {
            console.log(
                `[STJ Editor] 🧹 別キャラの画像エントリ ${removed} 件を整理 ` +
                `(${Object.keys(imageMap).length} → ${Object.keys(cleaned).length} entries)` +
                (alreadyMigrated ? ' [STコアによるデータ再取得を検知]' : '')
            );
            try {
                if (window.CharStore?.saveCharacterExtension) {
                    window.CharStore.saveCharacterExtension('image_display_extension', cleaned, { immediate: true, replace: true });
                }
            } catch (e) { /* ignore */ }
        }

        if (!alreadyMigrated) {
            markMigrationDoneForChar(charName);
        }

        return cleaned;
    }

    async function cleanMissingImageFiles(imageMap, charName) {
        if (!imageMap || typeof imageMap !== 'object' || !charName) return imageMap;

        const fileNames = new Set();
        const addFile = (p) => {
            if (typeof p !== 'string') return;
            const fn = extractFileNameFromPath(p);
            if (!fn) return;
            const resolved = resolveThumbToOriginal(fn);
            if (resolved) fileNames.add(resolved);
        };
        for (const val of Object.values(imageMap)) {
            if (Array.isArray(val)) val.forEach(addFile);
            else if (typeof val === 'string') addFile(val);
        }
        if (fileNames.size === 0) return imageMap;

        const existMap = new Map();
        await Promise.all([...fileNames].map(async (fn) => {
            const exists = await checkFileExistsOnServer(charName, fn);
            existMap.set(fn, exists);
        }));

        let removed = 0;
        const cleaned = {};
        const isMissing = (p) => {
            if (typeof p !== 'string') return false;
            const fn = extractFileNameFromPath(p);
            if (!fn) return false;
            const resolved = resolveThumbToOriginal(fn);
            return existMap.get(resolved) === false;
        };

        for (const [key, val] of Object.entries(imageMap)) {
            if (Array.isArray(val)) {
                const filtered = val.filter(p => {
                    if (isMissing(p)) {
                        console.log(`[STJ Editor] 🗑️ 存在しないファイルを除去: key="${key}" → ${p}`);
                        removed++;
                        return false;
                    }
                    return true;
                });
                cleaned[key] = filtered.length === 0 ? [] : (filtered.length === 1 ? filtered[0] : filtered);
            } else if (typeof val === 'string') {
                if (isMissing(val)) {
                    console.log(`[STJ Editor] 🗑️ 存在しないファイルを除去: key="${key}" → ${val}`);
                    removed++;
                    cleaned[key] = [];
                    continue;
                }
                cleaned[key] = val;
            } else {
                cleaned[key] = val;
            }
        }

        if (removed > 0) {
            console.log(
                `[STJ Editor] 🧹 存在しないファイル ${removed} 件を整理 ` +
                `(${Object.keys(imageMap).length} → ${Object.keys(cleaned).length} entries)`
            );
            try {
                window.CharStore?.saveCharacterExtension?.(
                    'image_display_extension', cleaned, { immediate: true, replace: true }
                );
                window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                    detail: { charName, imageMap: cleaned }
                }));
            } catch (e) { /* ignore */ }
        }

        return cleaned;
    }

    function normalizeConditionExpression(expr) {
        if (!expr || typeof expr !== 'string') return '';
        return expr.replace(/\band\b/gi, '+').replace(/\bor\b/gi, ',').replace(/\bnot\b/gi, '!');
    }

    function tokenizeCondition(expr) {
        const tokens = [];
        let i = 0;
        const len = expr.length;
        while (i < len) {
            const ch = expr[i];
            if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i++; continue; }
            if (ch === '(' || ch === ')' || ch === '!' || ch === '+' || ch === ',') {
                tokens.push({ type: ch, value: ch }); i++; continue;
            }
            let j = i;
            while (j < len && !'()!+,'.includes(expr[j])) j++;
            const raw = expr.slice(i, j).trim();
            if (raw) tokens.push({ type: 'KEYWORD', value: raw });
            i = j > i ? j : i + 1;
        }
        return tokens;
    }

    function parseConditionTokens(tokens) {
        let pos = 0;
        const peek = () => tokens[pos];
        const consume = (type) => {
            const t = tokens[pos];
            if (t && t.type === type) { pos++; return t; }
            return null;
        };
        function parseOr() {
            let node = parseAnd();
            while (peek() && peek().type === ',') { consume(','); const r = parseAnd(); node = { type: 'OR', left: node, right: r }; }
            return node;
        }
        function parseAnd() {
            let node = parseUnary();
            while (peek() && peek().type === '+') { consume('+'); const r = parseUnary(); node = { type: 'AND', left: node, right: r }; }
            return node;
        }
        function parseUnary() {
            if (peek() && peek().type === '!') { consume('!'); return { type: 'NOT', operand: parseUnary() }; }
            return parsePrimary();
        }
        function parsePrimary() {
            const t = peek();
            if (!t) return null;
            if (t.type === '(') { consume('('); const inner = parseOr(); consume(')'); return inner; }
            if (t.type === 'KEYWORD') { consume('KEYWORD'); return { type: 'KEYWORD', value: t.value }; }
            return null;
        }
        return parseOr();
    }

    function evaluateConditionNode(node, lowerText) {
        if (!node) return false;
        switch (node.type) {
            case 'KEYWORD': return lowerText.includes(node.value.toLowerCase());
            case 'AND': return evaluateConditionNode(node.left, lowerText) && evaluateConditionNode(node.right, lowerText);
            case 'OR': return evaluateConditionNode(node.left, lowerText) || evaluateConditionNode(node.right, lowerText);
            case 'NOT': return !evaluateConditionNode(node.operand, lowerText);
            default: return false;
        }
    }

    function evaluateCondition(condStr, text) {
        if (!condStr || !text) return false;
        try {
            const normalized = normalizeConditionExpression(condStr);
            const tokens = tokenizeCondition(normalized);
            if (tokens.length === 0) return false;
            const ast = parseConditionTokens(tokens);
            return evaluateConditionNode(ast, text.toLowerCase());
        } catch (error) { return false; }
    }

    function calcConditionComplexity(condition) {
        if (!condition || typeof condition !== 'string') return 0;
        return (
            (condition.match(/\band\b/gi) || []).length * 10 +
            (condition.match(/\bor\b/gi)  || []).length * 5  +
            (condition.match(/\+/g)       || []).length * 8  +
            (condition.match(/,/g)        || []).length * 4  +
            (condition.match(/!/g)        || []).length * 6  +
            (condition.match(/\(/g)       || []).length * 3  +
            (condition.match(/\)/g)       || []).length * 3  +
            condition.length
        );
    }

function showDeleteConfirmDialog(message, onConfirm, onCancel) {
    if (!confirmDialogEl) return;
    const msgEl = confirmDialogEl.querySelector('.stj-confirm-message');
    if (msgEl) {
        // ★ CSS 依存せず確実に改行させる
        msgEl.style.whiteSpace = 'pre-line';
        msgEl.textContent = String(message || '本当に削除しますか？');
    }
    pendingDeleteCallback = onConfirm;
    pendingCancelCallback = onCancel || null;
    confirmDialogEl.style.display = 'flex';
}

// ============================================================
// ★ ST の world_info キャッシュをサーバー状態と完全一致させる
// ============================================================
async function _forceSyncSTCacheWithServer(worldName) {
    if (!worldName) return { ok: false, reason: 'no_world' };
    const ctx = getSTContext();
    const headers = (typeof ctx?.getRequestHeaders === 'function')
        ? ctx.getRequestHeaders()
        : { 'Content-Type': 'application/json' };

    let serverData = null;
    try {
        const r = await fetch('/api/worldinfo/get', {
            method: 'POST', headers,
            body: JSON.stringify({ name: worldName }),
            cache: 'no-store',
        });
        if (r.ok) serverData = await r.json();
    } catch (e) { /* ignore */ }

    if (!serverData) return { ok: false, reason: 'fetch_failed' };
    const serverEntries = serverData.entries || {};
    const serverCount = Object.keys(serverEntries).length;

    // mod を取得
    let mod = null;
    try {
        if (typeof window.LorebookExpansion?.getWorldInfoModule === 'function') {
            mod = await window.LorebookExpansion.getWorldInfoModule();
        }
    } catch (e) {}
    if (!mod) {
        try { mod = await import('/scripts/world-info.js'); } catch (e) { mod = null; }
    }

    // 各 world_info を置換
    const targets = [
        ['window.world_info', window.world_info],
        ['ctx.world_info', ctx?.world_info],
        ['mod.world_info', mod?.world_info],
    ];

    const report = [];
    for (const [label, wi] of targets) {
        if (!wi) { report.push(`${label}: null`); continue; }
        try {
            const hasEntry = wi instanceof Map ? wi.has(worldName) : worldName in wi;
            const cur = wi instanceof Map ? wi.get(worldName) : wi[worldName];
            const curCount = cur?.entries
                ? (cur.entries instanceof Map ? cur.entries.size : Object.keys(cur.entries).length)
                : 0;

            // 置換（entriesオブジェクトをそのまま差し替え）
            const newEntry = {
                ...(cur && typeof cur === 'object' ? cur : {}),
                entries: serverEntries,
            };
            if (wi instanceof Map) {
                wi.set(worldName, newEntry);
            } else {
                wi[worldName] = newEntry;
            }

            // 事後確認
            const after = wi instanceof Map ? wi.get(worldName) : wi[worldName];
            const afterCount = after?.entries
                ? (after.entries instanceof Map ? after.entries.size : Object.keys(after.entries).length)
                : 0;
            report.push(`${label}: ${curCount}→${afterCount}件`);
        } catch (e) {
            report.push(`${label}: error ${e.message}`);
        }
    }
    console.log(`[STJ Editor] 🔄 STキャッシュ同期 (server=${serverCount}件): ${report.join(', ')}`);
    return { ok: true, serverCount, report };
}
    
// ============================================================
// ★ 幽霊エントリ（サーバーに無いのに DOM に残るエントリ）の継続監視
// ============================================================
let _ghostObserver = null;
let _ghostObserverTimer = null;
let _ghostObserverStopTimer = null;

function installGhostObserver(worldName) {
    if (!worldName) return;
    if (_ghostObserver) {
        try { _ghostObserver.disconnect(); } catch (e) { /* ignore */ }
        _ghostObserver = null;
    }
    if (_ghostObserverTimer) { clearTimeout(_ghostObserverTimer); _ghostObserverTimer = null; }
    if (_ghostObserverStopTimer) { clearTimeout(_ghostObserverStopTimer); _ghostObserverStopTimer = null; }

    const targets = [
        document.getElementById('world_popup'),
        document.getElementById('WorldInfo'),
    ].filter(Boolean);
    if (targets.length === 0) return;

    let checking = false;
const check = async () => {
    if (checking) return;
    checking = true;
    try {
        const ctx = getSTContext();
        const headers = (typeof ctx?.getRequestHeaders === 'function')
            ? ctx.getRequestHeaders()
            : { 'Content-Type': 'application/json' };
        const r = await fetch('/api/worldinfo/get', {
            method: 'POST', headers,
            body: JSON.stringify({ name: worldName }),
            cache: 'no-store',
        });
        if (!r.ok) return;
        const d = await r.json();
        const serverUids = new Set(
            Object.values(d.entries || {}).map(e => String(e.uid))
        );
        let removed = 0;
        const rootSelectors = ['#world_popup .world_entry', '#WorldInfo .world_entry', '#WorldInfo [uid]'];
        for (const sel of rootSelectors) {
            document.querySelectorAll(sel).forEach(el => {
                const domUid = el.getAttribute('uid');
                if (domUid && !serverUids.has(String(domUid))) {
                    // 先に非表示（レイアウトシフトを起こさない）
                    el.style.setProperty('display', 'none', 'important');
                    el.style.setProperty('visibility', 'hidden', 'important');
                    // 100ms後にDOMから完全除去
                    setTimeout(() => { try { el.remove(); } catch (e) {} }, 100);
                    removed++;
                }
            });
        }  // ★ 追加：for ループを閉じる（この1行が抜けていた）
        if (removed > 0) {
            console.log(`[STJ Editor] 👻 幽霊エントリ ${removed} 件を継続監視で削除`);
        }
    } catch (e) {
        /* ignore */
    } finally {
        checking = false;
    }
};

    _ghostObserver = new MutationObserver((mutations) => {
        const hasAdded = mutations.some(m =>
            m.type === 'childList' && m.addedNodes.length > 0
        );
        if (!hasAdded) return;
        if (_ghostObserverTimer) clearTimeout(_ghostObserverTimer);
        _ghostObserverTimer = setTimeout(() => {
            _ghostObserverTimer = null;
            check();
        }, 150);
    });
    targets.forEach(t => _ghostObserver.observe(t, { childList: true, subtree: true }));

    // 即時1回実行
    check();

    // ★ 30秒後に自動停止（修正③）
    _ghostObserverStopTimer = setTimeout(() => {
        if (_ghostObserver) {
            try { _ghostObserver.disconnect(); } catch (e) { /* ignore */ }
            _ghostObserver = null;
        }
        _ghostObserverStopTimer = null;
        console.log('[STJ Editor] 👻 幽霊監視を終了しました');
    }, 30000);
}

    // ============================================================
    // ★ 削除後ウォッチドッグ: 15秒間サーバーとDOM/キャッシュを強制同期
    // ============================================================
    function installPostDeletionWatcher(worldName, uid, comment) {
        if (!worldName) return;
        const startedAt = Date.now();
        const MAX_MS = 15000;
        let tick = 0;
        let stopped = false;
    
        const cleanDom = (serverUids) => {
            let removed = 0;
            const scan = (root, sel) => {
                if (!root) return;
                root.querySelectorAll(sel).forEach(el => {
                    const domUid = el.getAttribute('uid');
                    if (domUid && !serverUids.has(String(domUid))) {
                        el.remove(); removed++;
                    }
                });
            };
            scan(document.getElementById('world_popup'), '.world_entry');
            scan(document.getElementById('WorldInfo'), '.world_entry, [uid]');
            if (removed > 0) {
                console.log(`[STJ Editor] 🧹 幽霊DOM除去 (tick=${tick}): ${removed}件`);
            }
        };
    
        const tickFn = async () => {
            if (stopped) return;
            if (Date.now() - startedAt > MAX_MS) {
                stopped = true;
                console.log('[STJ Editor] 🛡️ 削除後ウォッチ終了');
                return;
            }
            tick++;
            try {
                const ctx = getSTContext();
                const headers = (typeof ctx?.getRequestHeaders === 'function')
                    ? ctx.getRequestHeaders()
                    : { 'Content-Type': 'application/json' };
                const r = await fetch('/api/worldinfo/get', {
                    method: 'POST', headers,
                    body: JSON.stringify({ name: worldName }),
                    cache: 'no-store',
                });
                if (!r.ok) return;
                const d = await r.json();
                const entries = d.entries || {};
    
                // サーバーに復活していたら再削除
                const revived = Object.keys(entries).some(k =>
                    (uid && String(entries[k]?.uid ?? k) === String(uid)) ||
                    (comment && String(entries[k]?.comment ?? '').trim() === String(comment).trim())
                );
                if (revived) {
                    console.log(`[STJ Editor] ⚠️ 復活検知 (tick=${tick}) → 再削除`);
                    stjRecordDeletedEntry(worldName, uid, comment || '');
                    const filtered = {};
                    for (const k of Object.keys(entries)) {
                        const isTarget = (uid && String(entries[k]?.uid ?? k) === String(uid))
                            || (comment && String(entries[k]?.comment ?? '').trim() === String(comment).trim());
                        if (!isTarget) filtered[k] = entries[k];
                    }
                    await fetch('/api/worldinfo/edit', {
                        method: 'POST', headers,
                        body: JSON.stringify({ name: worldName, data: { entries: filtered } }),
                    });
                }
    
                // STキャッシュ再同期 + DOM幽霊除去
                const serverUids = new Set(Object.values(entries).map(e => String(e?.uid)));
                try { await _forceSyncSTCacheWithServer(worldName); } catch (e) {}
                cleanDom(serverUids);
    
            } catch (e) { /* ignore */ }
            setTimeout(tickFn, 500);
        };
        setTimeout(tickFn, 200);
        console.log(`[STJ Editor] 🛡️ 削除後ウォッチ開始: uid=${uid}, comment="${comment || ''}"`);
    }

    const _stjProcessLockState = {
        activeCount: 0,
        keyBlocker: null,
        blockEvent: null,
    };

    function _stjEnsureProcessLockOverlayEl() {
        let overlay = document.getElementById('stj_process_lock_overlay');
        if (overlay) return overlay;

        overlay = document.createElement('div');
        overlay.id = 'stj_process_lock_overlay';
        overlay.setAttribute('role', 'status');
        overlay.setAttribute('aria-live', 'assertive');
        overlay.style.cssText = [
            'position: fixed',
            'inset: 0',
            'width: 100vw',
            'height: 100vh',
            'z-index: 2147483000',
            'display: none',
            'align-items: center',
            'justify-content: center',
            'background: rgba(0, 0, 0, 0.55)',
            'color: #ffffff',
            'font-size: calc(var(--exp-scale, 1) * 18px)',
            'font-weight: 700',
            'pointer-events: auto',
            'user-select: none',
        ].join(';');

        _stjProcessLockState.blockEvent = (ev) => {
            if (_stjProcessLockState.activeCount <= 0) return;
            ev.stopPropagation();
            ev.preventDefault();
        };
        _stjProcessLockState.keyBlocker = (ev) => {
            if (_stjProcessLockState.activeCount <= 0) return;
            ev.stopPropagation();
            ev.preventDefault();
        };

        ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel'].forEach((evtName) => {
            overlay.addEventListener(evtName, _stjProcessLockState.blockEvent, { capture: true });
        });
        document.addEventListener('keydown', _stjProcessLockState.keyBlocker, { capture: true });

        document.body.appendChild(overlay);
        return overlay;
    }

    function showStjProcessLockOverlay(message) {
        const overlay = _stjEnsureProcessLockOverlayEl();
        _stjProcessLockState.activeCount += 1;
        overlay.textContent = String(message || '処理中…');
        overlay.style.display = 'flex';
        overlay.style.pointerEvents = 'auto';
    }

    function hideStjProcessLockOverlay() {
        _stjProcessLockState.activeCount = Math.max(0, _stjProcessLockState.activeCount - 1);
        if (_stjProcessLockState.activeCount > 0) return;
        const overlay = document.getElementById('stj_process_lock_overlay');
        if (overlay) {
            overlay.style.display = 'none';
            overlay.style.pointerEvents = 'none';
        }
    }

    window.showStjProcessLockOverlay = showStjProcessLockOverlay;
    window.hideStjProcessLockOverlay = hideStjProcessLockOverlay;
    
// ============================================================
// ★ ロアブックエントリの直接削除（ST公式確認ダイアログを一切出さない）
//   ゴミ箱ボタンをクリックすると callGenericPopup が必ず走るため、
//   サーバー編集 + キャッシュ/DOM 同期をここで行う。
//   画像マッピング(image_display_extension)は残す。
// ============================================================
async function stjDeleteWorldEntryDirect(uid, entryName) {
    const worldName = getCharacterWorldInfoName();
    if (!worldName) return { ok: false, reason: 'no_world' };

    try {
        const wba = window.WorldbookAutoSelect;
        if (wba) {
            if (typeof wba.suppressAutoHeal === 'function') wba.suppressAutoHeal(worldName, uid);
            if (typeof wba.markAsDeleted === 'function') wba.markAsDeleted(worldName, uid);
            if (typeof wba.excludeFromSync === 'function') wba.excludeFromSync(worldName, uid);
            if (typeof wba.invalidateCache === 'function') wba.invalidateCache(worldName);
        }
    } catch (e) { /* ignore */ }
    
    const ctx = getSTContext();
    const headers = (typeof ctx?.getRequestHeaders === 'function')
        ? ctx.getRequestHeaders()
        : { 'Content-Type': 'application/json' };

    // 1. サーバーから最新の entries を取得
    let entries = null;
    try {
        const r = await fetch('/api/worldinfo/get', {
            method: 'POST', headers,
            body: JSON.stringify({ name: worldName }),
            cache: 'no-store',
        });
        if (r.ok) {
            const d = await r.json();
            entries = (d && d.entries) ? d.entries : {};
        }
    } catch (e) { /* ignore */ }

    if (!entries) {
        const mem = window.world_info?.[worldName]?.entries || ctx?.world_info?.[worldName]?.entries;
        if (mem) entries = JSON.parse(JSON.stringify(mem));
    }
    if (!entries) return { ok: false, reason: 'no_entries' };

    // 2. 対象キーを uid → comment の順で特定
    let targetKey = null;
    for (const k of Object.keys(entries)) {
        if (String(entries[k]?.uid ?? k) === String(uid)) { targetKey = k; break; }
    }
    if (targetKey === null && entryName) {
        const t = String(entryName).trim();
        for (const k of Object.keys(entries)) {
            if (String(entries[k]?.comment ?? '').trim() === t) { targetKey = k; break; }
        }
    }
    if (targetKey === null) return { ok: true, already: true };

    delete entries[targetKey];

    // 3. 最後の1件を消す場合に空保存ガードが復元してしまうため解除
    try { window.WorldbookAutoSelect?.clearEmptySaveGuard?.(worldName); } catch (e) { /* ignore */ }

    // 4. サーバーへ保存
    let saveOk = false;
    try {
        const resp = await fetch('/api/worldinfo/edit', {
            method: 'POST', headers,
            body: JSON.stringify({ name: worldName, data: { entries } }),
        });
        saveOk = resp.ok;
    } catch (e) { /* ignore */ }
    if (!saveOk) return { ok: false, reason: 'save_failed' };
    stjRecordDeletedEntry(worldName, uid, entryName || '');

    // ★ 3秒間サーバー状態を監視し、復活していたら再削除
    for (let attempt = 1; attempt <= 10; attempt++) {
        await new Promise(r => setTimeout(r, 300));
        try {
            const vr = await fetch('/api/worldinfo/get', {
                method: 'POST', headers,
                body: JSON.stringify({ name: worldName }),
                cache: 'no-store',
            });
            if (!vr.ok) continue;
            const vd = await vr.json();
            const vEntries = vd?.entries || {};
            const stillThere = Object.keys(vEntries).some(k =>
                (uid && String(vEntries[k]?.uid ?? k) === String(uid)) ||
                (entryName && String(vEntries[k]?.comment ?? '').trim() === String(entryName).trim())
            );
            if (!stillThere) {
                console.log(`[STJ Editor] ✅ 削除確認 (${attempt}/10)`);
                break;
            }
            console.log(`[STJ Editor] ⚠️ 復活検知 (${attempt}/10) → 再削除`);
            stjRecordDeletedEntry(worldName, uid, entryName || '');
            const filtered = {};
            for (const k of Object.keys(vEntries)) {
                const isTarget = (uid && String(vEntries[k]?.uid ?? k) === String(uid))
                    || (entryName && String(vEntries[k]?.comment ?? '').trim() === String(entryName).trim());
                if (!isTarget) filtered[k] = vEntries[k];
            }
            await fetch('/api/worldinfo/edit', {
                method: 'POST', headers,
                body: JSON.stringify({ name: worldName, data: { entries: filtered } }),
            });
        } catch (e) { /* ignore */ }
    }
    
    // ★ 削除の検証＋復活時の再削除
    for (let attempt = 1; attempt <= 5; attempt++) {
        await new Promise(r => setTimeout(r, 150));
        try {
            const vr = await fetch('/api/worldinfo/get', {
                method: 'POST', headers,
                body: JSON.stringify({ name: worldName }),
                cache: 'no-store',
            });
            if (!vr.ok) continue;
            const vd = await vr.json();
            const vEntries = vd?.entries || {};

            const stillThere = Object.keys(vEntries).some(k => {
                if (uid && String(vEntries[k]?.uid ?? k) === String(uid)) return true;
                if (entryName && String(vEntries[k]?.comment ?? '').trim() === String(entryName).trim()) return true;
                return false;
            });
            if (!stillThere) {
                console.log(`[STJ Editor] ✅ 削除検証OK (試行${attempt})`);
                break;
            }
    
            console.log(`[STJ Editor] ⚠️ 削除が復活、再削除 (試行${attempt})`);

            // 再度 WBAutoSelect を抑止
            try {
                const wba = window.WorldbookAutoSelect;
                if (wba?.suppressAutoHeal) wba.suppressAutoHeal(worldName, uid);
                if (wba?.invalidateCache) wba.invalidateCache(worldName);
            } catch (e) {}

            const filtered = {};
            for (const k of Object.keys(vEntries)) {
                const isTarget = (uid && String(vEntries[k]?.uid ?? k) === String(uid))
                    || (entryName && String(vEntries[k]?.comment ?? '').trim() === String(entryName).trim());
                if (!isTarget) filtered[k] = vEntries[k];
            }
            await fetch('/api/worldinfo/edit', {
                method: 'POST', headers,
                body: JSON.stringify({ name: worldName, data: { entries: filtered } }),
            });
        } catch (e) {
            console.warn('[STJ Editor] 削除検証エラー:', e);
        }
    }
    


// 5. ST 内部メモリキャッシュからも削除（module import 経由＋window/ctx 併用）
const _clearEntryCacheImpl = (es, uid, entryName) => {
    if (!es) return 0;
    let n = 0;
    const shouldDelete = (k, v) => {
        if (uid && String(v?.uid ?? k) === String(uid)) return true;
        if (entryName && String(v?.comment ?? '').trim() === String(entryName).trim()) return true;
        return false;
    };
    if (es instanceof Map) {
        for (const [k, v] of [...es]) if (shouldDelete(k, v)) { es.delete(k); n++; }
    } else if (typeof es === 'object') {
        for (const k of Object.keys(es)) if (shouldDelete(k, es[k])) { delete es[k]; n++; }
    }
    return n;
};

let _cacheCleared = 0;

// 5a. window / ctx 経由
for (const wi of [window.world_info, ctx?.world_info]) {
    if (!wi) continue;
    const entry = wi instanceof Map ? wi.get(worldName) : wi?.[worldName];
    if (entry?.entries) _cacheCleared += _clearEntryCacheImpl(entry.entries, uid, entryName);
}

// 5b. world-info.js モジュール経由（★ 実体はここにある）
try {
    let mod = null;
    if (typeof window.LorebookExpansion?.getWorldInfoModule === 'function') {
        mod = await window.LorebookExpansion.getWorldInfoModule();
    }
    if (!mod) {
        mod = await import('../../../../world-info.js').catch(() => null);
    }
    if (mod?.world_info) {
        const wi = mod.world_info;
        const entry = wi instanceof Map ? wi.get(worldName) : wi?.[worldName];
        if (entry?.entries) {
            const n = _clearEntryCacheImpl(entry.entries, uid, entryName);
            _cacheCleared += n;
            console.log(`[STJ Editor] 🧹 module.world_info から ${n} 件クリア ` +
                `(entriesは${entry.entries instanceof Map ? 'Map' : 'object'})`);
        } else {
            console.log(`[STJ Editor] ⚠️ module.world_info に "${worldName}" のエントリが見つからない`);
        }
    } else {
        console.log('[STJ Editor] ⚠️ module.world_info が取得できなかった');
    }
} catch (e) {
    console.warn('[STJ Editor] module cache clear error:', e);
}
console.log(`[STJ Editor] 🧹 内部キャッシュから合計 ${_cacheCleared} 件クリア`);


    
    // 6. LEX 残骸（プロンプト/テンプレ/解像度/ネガ/選択肢/変数）を削除
    try {
        window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
        if (entryName) window.LorebookExpansion?.removeEntryData?.(worldName, String(entryName).trim());
        if (uid !== undefined && uid !== null) window.LorebookExpansion?.removeEntryData?.(worldName, String(uid));
    } catch (e) { /* ignore */ }


// 6.5 ST 本体の world_info をサーバーから強制再取得
try {
    let mod = null;
    if (typeof window.LorebookExpansion?.getWorldInfoModule === 'function') {
        mod = await window.LorebookExpansion.getWorldInfoModule();
    }
    if (!mod) {
        mod = await import('../../../../world-info.js').catch(() => null);
    }

    if (mod) {
        // 6.5a 既存キャッシュを削除（試せる全経路）
        const tryDelete = (wi, label) => {
            if (!wi) return;
            try {
                if (wi instanceof Map) {
                    if (wi.has(worldName)) { wi.delete(worldName); console.log(`[STJ Editor] 🗑️ ${label}.world_info.delete("${worldName}")`); }
                } else if (typeof wi === 'object' && wi[worldName]) {
                    delete wi[worldName];
                    console.log(`[STJ Editor] 🗑️ delete ${label}.world_info["${worldName}"]`);
                }
            } catch (e) {}
        };
        tryDelete(mod.world_info, 'mod');
        tryDelete(window.world_info, 'window');
        tryDelete(ctx?.world_info, 'ctx');

        // 6.5b サーバーから強制再取得（immediately=true）
        if (typeof mod.loadWorldInfo === 'function') {
            try {
                await mod.loadWorldInfo(worldName, true);
                console.log('[STJ Editor] 🔄 loadWorldInfo(immediately=true) 実行完了');

                // 取得結果を検証
                const wi = mod.world_info;
                const entry = wi instanceof Map ? wi.get(worldName) : wi?.[worldName];
                const es = entry?.entries;
                if (es) {
                    const keys = es instanceof Map ? [...es.keys()] : Object.keys(es);
                    console.log(`[STJ Editor] 🔍 再取得後: ${keys.length}件 (uid=18存在? ${keys.some(k => String(k) === '18')})`);
                }
            } catch (e) {
                console.warn('[STJ Editor] loadWorldInfo エラー:', e);
            }
        }
    }
} catch (e) {
    console.warn('[STJ Editor] world_info 強制再取得エラー:', e);
}
    

// ★ 6.6（新規追加）image_display_extension からも該当キーを削除
try {
    const ctx2 = getSTContext();
    const char = ctx2?.characters?.[ctx2?.characterId] || ctx2?.character;
    if (char && entryName) {
        const key = String(entryName).trim();
        const ext = char?.data?.extensions?.image_display_extension;
        if (ext && typeof ext === 'object' && Object.prototype.hasOwnProperty.call(ext, key)) {
            delete ext[key];
            window.ImageDisplayTombstones?.markDeleted?.(char.name, [key]);
            try {
                window.CharStore?.saveCharacterExtension?.(
                    'image_display_extension', ext, { immediate: true, replace: true, unsetKeys: [key] }
                );
            } catch (e) { /* ignore */ }
            try {
                window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                    detail: { charName: char.name, imageMap: ext }
                }));
            } catch (e) { /* ignore */ }
            console.log(`[STJ Editor] 🧹 image_display_extension から "${key}" を削除`);
        }
    }
} catch (e) { /* ignore */ }
    
    
// 7. ロアブック編集画面の DOM から削除
try {
    document.querySelectorAll(
        `#world_popup .world_entry[uid="${escapeCssAttrValue(uid)}"]`
    ).forEach(el => el.remove());
} catch (e) { /* ignore */ }

    
// 8. ST内部キャッシュをサーバー状態に完全一致させる＋多段リフレッシュ
try {
    await _forceSyncSTCacheWithServer(worldName);
} catch (e) {
    console.warn('[STJ Editor] STキャッシュ同期エラー:', e);
}

for (const delay of [100, 500, 1500, 3000]) {
    setTimeout(() => {
        try { document.getElementById('world_refresh')?.click(); } catch (e) { /* ignore */ }
    }, delay);
}

// 8.5 幽霊DOM削除（保険：_forceSyncSTCacheWithServer が効けば発動しない）
const forceCleanGhostDom = async () => {
    try {
        const r = await fetch('/api/worldinfo/get', {
            method: 'POST', headers,
            body: JSON.stringify({ name: worldName }),
            cache: 'no-store',
        });
        if (!r.ok) return;
        const d = await r.json();
        const serverUids = new Set(
            Object.values(d.entries || {}).map(e => String(e.uid))
        );
        let removed = 0;
        document.querySelectorAll('#world_popup .world_entry').forEach(el => {
            const domUid = el.getAttribute('uid');
            if (domUid && !serverUids.has(String(domUid))) {
                el.remove();
                removed++;
            }
        });
        if (removed > 0) console.log(`[STJ Editor] 🧹 幽霊エントリ ${removed} 件を DOM から削除`);
    } catch (e) { /* ignore */ }
};
forceCleanGhostDom();
setTimeout(forceCleanGhostDom, 300);
setTimeout(forceCleanGhostDom, 1000);
setTimeout(forceCleanGhostDom, 2500);
    
    // 9. 更新通知
    try {
        if (ctx?.eventSource && ctx?.eventTypes?.WORLDINFO_UPDATED) {
            ctx.eventSource.emit(ctx.eventTypes.WORLDINFO_UPDATED, worldName, uid);
        }
    } catch (e) { /* ignore */ }
    installPostDeletionWatcher(worldName, uid, entryName || '');
    console.log(`[STJ Editor] 🗑️ エントリ直接削除完了: world="${worldName}", uid=${uid}, name="${entryName}"`);
    return { ok: true };
}
    
    function hideDeleteConfirmDialog() {
        if (!confirmDialogEl) return;
        confirmDialogEl.style.display = 'none';
        pendingDeleteCallback = null;
        pendingCancelCallback = null;
    }

    function showMessageDialog(text) {
        if (!messageDialogEl) return;
        const textEl = messageDialogEl.querySelector('.stj-message-text');
        if (textEl) textEl.textContent = text;
        messageDialogEl.style.display = 'flex';
    }

    function hideMessageDialog() {
        if (!messageDialogEl) return;
        messageDialogEl.style.display = 'none';
    }

    function resetFormToEmpty() {
        restoreSpecialPreviewsToOrigin();

        const defaultCell = document.querySelector('.stj-special-item:nth-child(1)');
        if (defaultCell) {
            setCellImages(defaultCell, []);
            updateCellPreview(defaultCell);
        }

        const thumbnailCell = document.querySelector('.stj-special-item:nth-child(2)');
        if (thumbnailCell) {
            setCellImages(thumbnailCell, []);
            updateCellPreview(thumbnailCell);
        }

        const container = document.getElementById('stj_keywords_container');
        if (container) {
            delete container.dataset.stjBaseMinW;
            delete container.dataset.stjBaseMinH;
            delete container.dataset.stjTreeBottom;
            delete container.dataset.stjAppliedScale;
            container.innerHTML = '';
            addKeywordRowWithData(container, 0, { keyword: '', images: [] });
        }

        const testInput = document.getElementById('stj_test_input');
        if (testInput) testInput.value = '';

        runLiveTest();
        syncStandaloneContainerTopState();
    }

    // ===== 最新のロアブックエントリ名へ同期 =====
    async function syncEditorWithLatestLorebook(charName, options = {}) {
        const { readOnly = false } = options;
        if (!charName) return false;
        const syncGeneration = _stjLorebookSyncGeneration;
        const worldName = getCharacterWorldInfoName();
        if (!worldName) return false;
        if (!readOnly) {
            try {
                window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
            } catch (e) { /* ignore */ }
        }
        const entries = await loadWorldInfoEntries(worldName);
        if (syncGeneration !== _stjLorebookSyncGeneration) return false;
        if (!entries || typeof entries !== 'object') return false;
        const list = Array.isArray(entries) ? entries : Object.values(entries);
        if (list.length === 0) return false;
    
        const currentImageMap = getCurrentImageMapFromCharData(charName);
        const imageMap = currentImageMap || {};
    
        // ★ 有効なキーワード集合を構築（ロアブックの実エントリから）
        const validKeywords = new Set();
        for (const entry of list) {
            const kw = getEntryKeyword(entry);
            if (kw) validKeywords.add(String(kw).trim());
            const keys = getEntryKeys(entry);
            keys.forEach(k => {
                const t = String(k).trim();
                if (t) validKeywords.add(t);
            });
        }
        if (!readOnly && currentImageMap) {
            const revivedKeys = new Set();
            for (const key of Array.from(_explicitlyDeletedKeys)) {
                if (validKeywords.has(key)) {
                    _explicitlyDeletedKeys.delete(key);
                    revivedKeys.add(key);
                }
            }
            const persistedDeletedKeys = window.ImageDisplayTombstones?.getDeletedKeys?.(charName);
            for (const key of persistedDeletedKeys || []) {
                if (validKeywords.has(key)) revivedKeys.add(key);
            }
            if (revivedKeys.size > 0) {
                window.ImageDisplayTombstones?.unmarkDeleted?.(charName, Array.from(revivedKeys));
            }
        }
        // ★ imageMap から残骸を完全除去
        let imageMapChanged = false;
        const deletedKeys = new Set();
        for (const key of (readOnly ? [] : Object.keys(imageMap))) {
            if (key === 'default' || key === 'thumbnail') continue;
            const trimmed = String(key).trim();
            if (!trimmed) {
                delete imageMap[key];
                imageMapChanged = true;
                continue;
            }
            const hasValidPart = isValidKeywordKey(trimmed, validKeywords);
            if (!hasValidPart) {
                const renamedAt =
                    window.__stjRecentImageRenames?.get(String(key)) || 0;
                if (renamedAt && Date.now() - renamedAt < 60000) {
                    console.log(`[STJ Editor] 改名直後のため残骸削除をスキップ: "${key}"`);
                    continue;
                }

                if (typeof _explicitlyDeletedKeys !== 'undefined' && _explicitlyDeletedKeys) {
                    _explicitlyDeletedKeys.add(key);
                }
                deletedKeys.add(key);
                delete imageMap[key];
                imageMapChanged = true;
                console.log(`[STJ Editor] 🧹 無効な残骸キーワードを imageMap から削除: "${key}"`);
            }
        }
        if (deletedKeys.size > 0) {
            window.ImageDisplayTombstones?.markDeleted?.(charName, Array.from(deletedKeys));
        }
    
        // ★ 即座に char.data.extensions に反映し、saveCharacterDebounced でサーバーに保存
        if (imageMapChanged) {
            try {
                const ctx = getSTContext();
                const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
                if (char?.name === charName) {
                    if (!char.data) char.data = {};
                    if (!char.data.extensions) char.data.extensions = {};
                    char.data.extensions.image_display_extension = imageMap;
                    
                    // CharStore にも即座に保存
                    if (window.CharStore?.saveCharacterExtension) {
                        window.CharStore.saveCharacterExtension(
                            'image_display_extension',
                            imageMap,
                            { immediate: true, replace: true, unsetKeys: Array.from(deletedKeys) }
                        );
                    }
                    
                    // ★ キャラクター本体を即保存（PNG/JSON に反映）
                    if (typeof window.saveCharacterDebounced === 'function') {
                        window.saveCharacterDebounced();
                    } else if (typeof ctx?.saveCharacterDebounced === 'function') {
                        ctx.saveCharacterDebounced();
                    }
                    
                    window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                        detail: { charName, imageMap }
                    }));
                }
            } catch (e) {
                console.warn('[STJ Editor] imageMap 保存エラー:', e);
            }
        }
    
        const orderedEntries = [...list].sort((a, b) => {
            const oa = Number(a?.order ?? a?.displayIndex ?? 0);
            const ob = Number(b?.order ?? b?.displayIndex ?? 0);
            return oa - ob;
        });
    
        const container = document.getElementById('stj_keywords_container');
        if (!container) return false;
    
        const existingCells = Array.from(container.querySelectorAll('.stj-keyword-item'));
        const cellByUid = new Map();
        const unusedCellsByKw = new Map();
        for (const cell of existingCells) {
            const u = getCellUid(cell);
            const k = getCellKeyword(cell).trim();
            if (u) {
                cellByUid.set(u, cell);
            } else if (k) {
                if (!unusedCellsByKw.has(k)) unusedCellsByKw.set(k, []);
                unusedCellsByKw.get(k).push(cell);
            }
        }
    
        const usedCells = new Set();
        const usedMapKeys = new Set();
        let idx = 0;
        for (const entry of orderedEntries) {
            if (!entry) continue;
            const latestName = getEntryKeyword(entry);
            const uid = getEntryUid(entry);
            if (!latestName || isCommonRuleName(latestName)) continue;
    
            const keys = getEntryKeys(entry).map(k => String(k).trim()).filter(Boolean);
            const candidates = [latestName, ...keys];
            let matchedKey = null;
            for (const cand of candidates) {
                if (Object.prototype.hasOwnProperty.call(imageMap, cand) && !usedMapKeys.has(cand)) {
                    matchedKey = cand;
                    break;
                }
            }
            if (matchedKey) usedMapKeys.add(matchedKey);
    
            const files = matchedKey
                ? (Array.isArray(imageMap[matchedKey]) ? imageMap[matchedKey] : [imageMap[matchedKey]])
                    .map(p => extractFileNameFromPath(p))
                    .filter(Boolean)
                : [];
    
            let cell = uid ? cellByUid.get(uid) : null;
            if (!cell) {
                const pool = unusedCellsByKw.get(latestName) || [];
                while (pool.length > 0 && !cell) {
                    const candCell = pool.shift();
                    if (!usedCells.has(candCell)) cell = candCell;
                }
            }
    
            if (cell) {
                usedCells.add(cell);
                setCellUid(cell, uid);
                setCellKeyword(cell, latestName);
                setCellImages(cell, files);
                updateCellPreview(cell);
                container.appendChild(cell);
            } else {
                addKeywordRowWithData(container, idx, { uid, keyword: latestName, images: files });
            }
            idx++;
        }
    
        for (const cell of existingCells) {
            if (!usedCells.has(cell)) cell.remove();
        }
    
        if (container.querySelectorAll('.stj-keyword-item').length === 0) {
            addKeywordRowWithData(container, 0, { uid: '', keyword: '', images: [] });
        }
    
        runLiveTest();
        if (readOnly) _stjScheduleTreeLayout({ suppressReconcile: true });
        else _stjScheduleTreeLayout();
        return true;
    }

    async function restartJsonTree() {
        const charName = document.getElementById('stj_char_name_display')?.textContent?.trim()
            || detectCharacterNameFromDOM() || '';
        const container = document.getElementById('stj_keywords_container');
        if (!charName || !container) return false;

        const imageMap = getCurrentImageMapFromCharData(charName) || {};
        _stjLorebookSyncGeneration++;
        const restartGeneration = _stjLorebookSyncGeneration;
        _editorLoading = true;
        window.StjAutoExport?.suppress('tree-restart');
        try {
            container.innerHTML = '';
            delete container.dataset.stjBaseMinW;
            delete container.dataset.stjBaseMinH;
            delete container.dataset.stjTreeBottom;
            delete container.dataset.stjAppliedScale;

            populateFormFromImageMap(imageMap);
            await syncEditorWithLatestLorebook(charName, { readOnly: true });
            if (restartGeneration !== _stjLorebookSyncGeneration) return false;
            _stjScheduleTreeLayout({ suppressReconcile: true });
            refreshAllCellPreviews(0);
            runLiveTest();
            syncStandaloneContainerTopState();
            return true;
        } catch (error) {
            console.warn('[STJ Editor] JSONツリー再起動エラー:', error);
            return false;
        } finally {
            _editorLoading = false;
            window.StjAutoExport?.suppressFor(2000);
            window.StjAutoExport?.resume('tree-restart');
        }
    }
    
    // ===== ①ロアブック本体・②Lorebook Expansion・③画像マッピングの一括JSON自動出力 =====
    let _bundleExportTimer = null;
    let _bundleExportInFlight = false;

    async function exportUnifiedBundleJson(options = {}) {
        const { silent = true, charName: explicitCharName = '' } = options;

        // ★ 抑止期間中（ギャラリー開閉・エディタロード中）は一切出力しない
        if (window.StjAutoExport?.isSuppressed()) {
            return { ok: false, reason: 'suppressed' };
        }
        // ★ 自動出力は最短間隔を空ける（手動 silent:false は常に通す）
        if (window.StjAutoExport?.shouldThrottle(silent)) {
            console.debug('[STJ Editor] ⏭ auto-export throttled');
            return { ok: false, reason: 'throttled' };
        }
        window.StjAutoExport?.markDone();

        const charName = explicitCharName || detectCharacterNameFromDOM();
        if (!charName) {
            console.warn('[STJ Editor] ❌ 一括JSON出力スキップ: キャラクター名が取得できません');
            return { ok: false, reason: 'no_char' };
        }
        // ★ 通常クリック（PNG export）と同一の PNG を CharStore 経由で書き出す
        //    （アバター PNG が取れない場合は Shift+クリックと同じ JSON にフォールバック）
        if (window.CharStore?.exportCurrentCharacterPngToFiles) {
            const r = await window.CharStore.exportCurrentCharacterPngToFiles({ expectedCharName: charName });
            if (r.ok && !silent) window.GicApi?.showBottomToast?.(`キャラクターカード全体を出力しました: ${r.path}`);
            return r;
        }
        if (_bundleExportInFlight) return { ok: false, reason: 'in_flight' };
        _bundleExportInFlight = true;
        
        let bundlePayload = null;
    
        try {
            console.log(`[STJ Editor] 🚀 キャラクターカード全体形式での一括JSON出力開始: charName="${charName}"`);
            
            const ctx = window.SillyTavern?.getContext?.();
            const charObj = ctx?.characters?.[ctx?.characterId];
            if (!charObj) {
                throw new Error('キャラクターオブジェクトが見つかりません');
            }
    
            // 1. キャラクター基本データの複製 (V3形式に準拠)
            const charData = charObj.data || {};
            const charExt = charData.extensions || {};
            
            bundlePayload = {
                name: charObj.name || charName,
                description: charData.description || '',
                personality: charData.personality || '',
                scenario: charData.scenario || '',
                first_mes: charData.first_mes || '',
                mes_example: charData.mes_example || '',
                creator_notes: charData.creator_notes || '',
                system_prompt: charData.system_prompt || '',
                post_history_instructions: charData.post_history_instructions || '',
                tags: Array.isArray(charData.tags) ? [...charData.tags] : [],
                creator: charData.creator || '',
                character_version: charData.character_version || '',
                alternate_greetings: Array.isArray(charData.alternate_greetings) ? [...charData.alternate_greetings] : [],
                extensions: structuredClone(charExt),
                character_book: {
                    name: '',
                    entries: []
                },
                avatar_url: charObj.avatar || '',
                ch_name: charObj.name || charName,
                create_date: new Date().toISOString()
            };
    
            // 2. ロアブック本体の取得と変換
            const worldName = getCharacterWorldInfoName() || (window.LorebookExpansion?.getChoicesWorldName ? window.LorebookExpansion.getChoicesWorldName() : null);
            console.log(`[STJ Editor] 📌 解決された worldName: "${worldName}"`);
            
            if (worldName) {
                bundlePayload.character_book.name = worldName;
                try {
                    window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
                } catch (e) { /* ignore */ }
                
                const rawEntries = await loadWorldInfoEntries(worldName);
                if (rawEntries && typeof rawEntries === 'object') {
                    // SillyTavern エクスポート形式に変換
                    const positionMap = {
                        0: 'before_char',
                        1: 'after_char',
                        2: 'before_example',
                        3: 'after_example',
                        4: 'author_note',
                        5: 'in_depth_prompt'
                    };
    
                    bundlePayload.character_book.entries = Object.values(rawEntries).map(entry => {
                        const uid = entry.uid !== undefined ? entry.uid : (entry.id !== undefined ? entry.id : 0);
                        
                        // extensions の補完 (window.world_info から最新データを取得)
                        let ext = entry.extensions || {};
                        const wiEntries = window.world_info?.[worldName]?.entries || {};
                        if (Object.keys(ext).length === 0 && wiEntries[uid] && wiEntries[uid].extensions) {
                            ext = wiEntries[uid].extensions;
                        }
    
                        // keys の正規化
                        let keys = [];
                        if (Array.isArray(entry.keys) && entry.keys.length) keys = entry.keys;
                        else if (Array.isArray(entry.key) && entry.key.length) keys = entry.key;
                        else if (typeof entry.keys === 'string' && entry.keys.trim()) keys = [entry.keys];
                        else if (typeof entry.key === 'string' && entry.key.trim()) keys = [entry.key];
    
                        // secondary_keys の正規化
                        let secondaryKeys = [];
                        if (Array.isArray(entry.keysecondary)) secondaryKeys = entry.keysecondary;
                        else if (Array.isArray(entry.secondary_keys)) secondaryKeys = entry.secondary_keys;
    
                        // position の変換
                        let position = 'after_char';
                        if (typeof entry.position === 'number') {
                            position = positionMap[entry.position] || 'after_char';
                        } else if (typeof entry.position === 'string') {
                            position = entry.position;
                        }
    
                        // enabled の変換 (disable の反転)
                        const enabled = entry.disable !== undefined ? !entry.disable : (entry.enabled !== undefined ? entry.enabled : true);
                        
                        // insertion_order の変換 (order から)
                        const insertionOrder = entry.order !== undefined ? entry.order : (entry.insertion_order !== undefined ? entry.insertion_order : 100);
    
                        return {
                            id: uid,
                            keys: keys,
                            secondary_keys: secondaryKeys,
                            comment: entry.comment || '',
                            content: entry.content || '',
                            constant: entry.constant !== undefined ? entry.constant : false,
                            selective: entry.selective !== undefined ? entry.selective : false,
                            insertion_order: insertionOrder,
                            enabled: enabled,
                            position: position,
                            use_regex: entry.use_regex !== undefined ? entry.use_regex : (entry.useRegex !== undefined ? entry.useRegex : false),
                            extensions: ext
                        };
                    }).sort((a, b) => a.id - b.id);
                    
                    console.log(`[STJ Editor] 📚 ロアブックエントリを変換完了: ${bundlePayload.character_book.entries.length} 件`);
                }
            }
    
            // 3. 拡張機能データの最新状態を統合
            // ② Lorebook Expansion データ (per-world store から取得)
            const lexFromStore = (worldName && ctx?.extensionSettings?.lorebook_expansion?.data?.[worldName])
                ? structuredClone(ctx.extensionSettings.lorebook_expansion.data[worldName]) : {};
            
            // ③ JSON編集ツリー（画像マッピング）データ
            const imageMap = structuredClone(getCurrentImageMapFromCharData(charName) || charExt.image_display_extension || {});
            const bagState = structuredClone(charExt.image_display_bag_state || {});
            const meta = structuredClone(charExt.image_display_extension_meta || {});
    
            // extensions オブジェクトに統合
            if (!bundlePayload.extensions) bundlePayload.extensions = {};
            bundlePayload.extensions.lorebook_expansion = lexFromStore;
            bundlePayload.extensions.image_display_extension = imageMap;
            bundlePayload.extensions.image_display_bag_state = bagState;
            if (Object.keys(meta).length > 0) {
                bundlePayload.extensions.image_display_extension_meta = meta;
            }
            
            // world 紐付けも確実に含める
            if (worldName) {
                bundlePayload.extensions.world = worldName;
            }
    
            // 4. ファイル出力
            const payloadStr = JSON.stringify(bundlePayload, null, 2);
            const asciiPart = String(charName).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
            const nonAsciiHash = Array.from(String(charName)).reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) >>> 0), 0).toString(36);
            const safeFileBase = asciiPart ? `${asciiPart}_${nonAsciiHash}_card` : `char_${nonAsciiHash}_card`;
            const targetRelativePath = `${safeFileBase}.json`;
            const base64Data = btoa(unescape(encodeURIComponent(payloadStr)));
            const headers = typeof ctx?.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : { 'Content-Type': 'application/json' };
                
            const res = await fetch('/api/files/upload', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name: targetRelativePath, data: base64Data })
            });
            
            if (!res.ok) {
                const errText = await res.text().catch(() => '');
                throw new Error(`HTTP ${res.status} ${errText}`.trim());
            }
            
            console.log(`[STJ Editor] ✅ キャラクターカード全体形式のJSONを出力しました: ${targetRelativePath} (サイズ: ${(payloadStr.length / 1024).toFixed(1)} KiB, エントリ数: ${bundlePayload.character_book.entries.length})`);
            if (!silent) window.GicApi?.showBottomToast?.(`キャラクターカード全体を出力しました: ${targetRelativePath}`);
            return { ok: true, path: targetRelativePath };
        } catch (err) {
            console.warn('[STJ Editor] ❌ 一括JSON自動出力エラー:', err);
            if (bundlePayload) {
                try {
                    const safeCharName = String(charName).replace(/[\\/:*?"<>|]/g, '_');
                    const blob = new Blob([JSON.stringify(bundlePayload, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${safeCharName}_card.json`;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    return { ok: true, downloaded: true, fileName: `${safeCharName}_card.json` };
                } catch (dlErr) {
                    return { ok: false, error: String(err) };
                }
            }
            return { ok: false, error: String(err) };
        } finally {
            _bundleExportInFlight = false;
        }
    }

    function scheduleUnifiedBundleExport(charName = '', delayMs = 800) {
        // ★ 読み込み中・ギャラリー開閉中は予約しない
        if (window.StjAutoExport?.isSuppressed()) return;
        if (_bundleExportTimer) clearTimeout(_bundleExportTimer);
        _bundleExportTimer = setTimeout(() => {
            _bundleExportTimer = null;
            // ★ タイマー発火時点でも再チェック（800ms 以内に抑止が入るケース）
            if (window.StjAutoExport?.isSuppressed()) return;
            exportUnifiedBundleJson({ silent: true, charName });
        }, delayMs);
    }

    let _stjCellContextMenuEl = null;
    let _stjCellContextTarget = null;
    
    function closeStjCellContextMenu() {
        if (_stjCellContextMenuEl) {
            _stjCellContextMenuEl.remove();
            _stjCellContextMenuEl = null;
        }
        _stjCellContextTarget = null;
        document.removeEventListener('mousedown', handleOutsideCellContextMenu, true);
        document.removeEventListener('keydown', handleCellContextMenuKeydown, true);
    }
    
    function handleOutsideCellContextMenu(e) {
        if (!_stjCellContextMenuEl) return;
        if (_stjCellContextMenuEl.contains(e.target)) return;
        closeStjCellContextMenu();
    }
    
    function handleCellContextMenuKeydown(e) {
        if (e.key === 'Escape') {
            closeStjCellContextMenu();
        }
    }
    
    function openStjCellContextMenu(cell, clientX, clientY) {
        closeStjCellContextMenu();
        if (!cell) return;
    
        _stjCellContextTarget = cell;
    
        const menu = document.createElement('div');
        menu.id = 'stj_cell_context_menu';
        menu.style.cssText = [
            'position: fixed',
            'z-index: 27000',
            'display: inline-flex',
            'align-items: center',
            'gap: 6px',
            'padding: 6px 8px',
            'background: #1e1b24',
            'border: 1px solid #9ca3af',
            'border-radius: 6px',
            'box-shadow: 0 10px 28px rgba(0, 0, 0, 0.75)',
            'user-select: none',
        ].join(';');
    
        const createItemButton = (label, onClick) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = label;
            btn.style.cssText = [
                'padding: 5px 10px',
                'background: #2d2838',
                'color: #f9fafb',
                'border: 1px solid #6b7280',
                'border-radius: 4px',
                'font-size: calc(var(--exp-scale, 1) * 13px)',
                'font-weight: bold',
                'cursor: pointer',
                'white-space: nowrap',
            ].join(';');
    
            btn.addEventListener('mouseenter', () => {
                btn.style.background = '#4b5563';
                btn.style.borderColor = '#f9fafb';
            });
            btn.addEventListener('mouseleave', () => {
                btn.style.background = '#2d2838';
                btn.style.borderColor = '#6b7280';
            });
            btn.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                onClick(_stjCellContextTarget);
                closeStjCellContextMenu();
            });
            return btn;
        };
    
        const deleteBtn = createItemButton('セル削除', (targetCell) => {
            // 対象セルへの削除処理（後続で実装）
            void targetCell;
        });
    
        const branchBtn = createItemButton('分岐追加', (targetCell) => {
            // 対象セルへの分岐追加処理（後続で実装）
            void targetCell;
        });
    
        const cancelBtn = createItemButton('キャンセル', () => {
            // closeStjCellContextMenu() で閉じる
        });
    
        menu.appendChild(deleteBtn);
        menu.appendChild(branchBtn);
        menu.appendChild(cancelBtn);
    
        document.body.appendChild(menu);
        _stjCellContextMenuEl = menu;
    
        const rect = menu.getBoundingClientRect();
        const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
        const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
        menu.style.left = `${Math.min(Math.max(8, clientX), maxLeft)}px`;
        menu.style.top = `${Math.min(Math.max(8, clientY), maxTop)}px`;
    
        setTimeout(() => {
            document.addEventListener('mousedown', handleOutsideCellContextMenu, true);
            document.addEventListener('keydown', handleCellContextMenuKeydown, true);
        }, 0);
    }
    
    function bindStjCellContextMenuListeners(exportModal) {
        const scope = exportModal || document.getElementById('stj_export_modal');
        if (!scope || scope.dataset.stjCellContextBound === '1') return;
        scope.dataset.stjCellContextBound = '1';
    
        scope.addEventListener('contextmenu', (e) => {
            const cell = e.target.closest?.('.stj-cell, .stj-special-item, [data-stj-cell], td, [role="gridcell"]');
            if (!cell || !scope.contains(cell)) return;
    
            e.preventDefault();
            e.stopPropagation();
            openStjCellContextMenu(cell, e.clientX, e.clientY);
        });
    }
    
    function openExportModal() {
        if (!stjModalEl) return;
        if (stjModalEl.style.display === 'block') {
            updateTreeHorizontalScrollbar(document.getElementById('stj_keywords_container'));
            return;
        }

        stjModalEl.style.display = 'block';
        stjModalEl.style.position = 'fixed';
        stjModalEl.style.top = '0px';
        stjModalEl.style.left = 'auto';
        stjModalEl.style.right = '0';
        stjModalEl.style.width = '70.5vw';
        stjModalEl.style.minWidth = '500px';
        stjModalEl.style.height = '100vh';
        stjModalEl.style.zIndex = '10001';
        stjModalEl.scrollTop = 0;
        updateTreeHorizontalScrollbar(document.getElementById('stj_keywords_container'));
        document.body.classList.add('stj-editor-open');
        modalOpenedTimestamp = Date.now();

        const charName = detectCharacterNameFromDOM() || '';
        const nameEl = document.getElementById('stj_char_name_display');
        if (nameEl) nameEl.textContent = charName;

        _editorLoading = true;
        resetFormToEmpty();
        // ★ エディタのロードは「読み込み」であり編集ではない。
        //   loadExistingJSONData → saveData → scheduleUnifiedBundleExport
        //   による PNG 再アップロードを禁止する。
        window.StjAutoExport?.suppress('openExportModal');
        (async () => {
            try {
                let effectiveCharName = charName;
                if (!effectiveCharName) {
                    for (let i = 0; i < 10; i++) {
                        await new Promise(r => setTimeout(r, 200));
                        effectiveCharName = detectCharacterNameFromDOM() || '';
                        if (effectiveCharName) {
                            if (nameEl) nameEl.textContent = effectiveCharName;
                            console.log(`[STJ Editor] charName を遅延取得: ${effectiveCharName}`);
                            break;
                        }
                    }
                }

                if (!effectiveCharName) {
                    console.warn('[STJ Editor] charName を取得できませんでした（フォームは空のまま）');
                }

                const hasCharData = await loadExistingJSONData(effectiveCharName);
                if (!hasCharData) {
                    loadSavedData(effectiveCharName);
                } else {
                    console.log('[STJ Editor] character.data を権威ソースとして使用（extensionSettings フォールバック無効）');
                }
                await syncEditorWithLatestLorebook(effectiveCharName);
                refreshAllCellPreviews(200);
                setTimeout(() => {
                    refreshAllCellPreviews(800);
                }, 800);
                setupPreviewListeners();
                runLiveTest();
                syncStandaloneContainerTopState();
            } catch (err) {
                console.error('[STJ Editor] モーダル表示エラー:', err);
            } finally {
                requestAnimationFrame(() => updateTreeHorizontalScrollbar(document.getElementById('stj_keywords_container')));
                _editorLoading = false;
                // ★ 解除後 2 秒は trailing タイマーも無効化
                window.StjAutoExport?.suppressFor(2000);
                window.StjAutoExport?.resume('openExportModal');
            }
        })();
    }

    function closeExportModalInternal() {
        if (!stjModalEl) return;
        flushAutoSave();
        try {
            if (window.CharStore?.flushCharacterExtension) {
                window.CharStore.flushCharacterExtension('image_display_extension');
            }
        } catch (e) { /* ignore */ }
        closeCellModal(false);
        restoreSpecialPreviewsToOrigin();
        stjModalEl.style.display = 'none';
        document.body.classList.remove('stj-editor-open');
    }

    function closeExportModal(opts = {}) {
        if (!stjModalEl) return;
        const { fromGallery = false, force = false } = opts;
        if (stjModalEl.style.display !== 'block') return;
        if (!force && isDialogActive) return;
        closeExportModalInternal();
        if (!fromGallery) {
            if (window.GicApi?.closeGallery) {
                try { window.GicApi.closeGallery(); } catch (e) { /* ignore */ }
            }
        }
    }

    // 1. createCellModal() 内: #stj_cell_modal_keyword_display を削除し、comment 編集欄を同じ位置へ挿入
    function ensureCellModalCommentHeaderEditor(modal) {
        if (!modal) return null;
    
        const kwDisplay = modal.querySelector('#stj_cell_modal_keyword_display');
        let wrap = modal.querySelector('#stj_cell_modal_comment_wrap');
        let textarea = wrap?.querySelector('textarea[name="comment"]');
    
        if (!wrap) {
            wrap = document.createElement('div');
            wrap.id = 'stj_cell_modal_comment_wrap';
            wrap.className = 'flex-container flex1';
            wrap.style.cssText = 'flex:1;min-width:120px;margin:0;padding:0;align-items:center;';
    
            textarea = document.createElement('textarea');
            textarea.className = 'text_pole';
            textarea.setAttribute('rows', '1');
            textarea.setAttribute('name', 'comment');
            textarea.setAttribute('data-i18n', '[placeholder]Entry Title/Memo');
            textarea.setAttribute('placeholder', 'エントリータイトル/メモ');
            textarea.setAttribute(
                'style',
                'width: 100%; font-size: 25px; min-height: 0px; resize: none; line-height: 1.3;'
            );
    
            wrap.appendChild(textarea);
    
            if (kwDisplay && kwDisplay.parentElement) {
                kwDisplay.parentElement.replaceChild(wrap, kwDisplay);
            } else {
                const header =
                    modal.querySelector('.stj-cell-modal-header, .stj_cell_modal_header, .modal-header') ||
                    modal.firstElementChild;
                const cancelBtn = modal.querySelector('#stj_cell_modal_cancel');
                if (header && cancelBtn && cancelBtn.parentElement === header) {
                    cancelBtn.insertAdjacentElement('afterend', wrap);
                } else if (header) {
                    header.appendChild(wrap);
                }
            }
        } else {
            if (kwDisplay) kwDisplay.remove();
            textarea.className = 'text_pole';
            textarea.setAttribute('rows', '1');
            textarea.setAttribute('name', 'comment');
            textarea.setAttribute('data-i18n', '[placeholder]Entry Title/Memo');
            textarea.setAttribute('placeholder', 'エントリータイトル/メモ');
            textarea.setAttribute(
                'style',
                'width: 100%; font-size: 25px; min-height: 0px; resize: none; line-height: 1.3;'
            );
        }
    
        if (textarea && textarea.dataset.stjEnterApplyBound !== '1') {
            textarea.dataset.stjEnterApplyBound = '1';
            textarea.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' || e.shiftKey) return;
                if (e.isComposing || e.keyCode === 229) return;

                e.preventDefault();
                e.stopPropagation();
                applyCellModal();
            });
        }

        if (textarea && textarea.dataset.stjEnterApplyBound !== '1') {
            textarea.dataset.stjEnterApplyBound = '1';
            textarea.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter' || e.shiftKey) return;
                if (e.isComposing || e.keyCode === 229) return;
                e.preventDefault();
                e.stopPropagation();
                applyCellModal();
            });
        }

        return textarea;
    }
    
    // 2. 入力内容をロアブックエントリの「名前(comment)」と「キーワード(key/keys)」へ同期
    function syncModalCommentToLorebookEntry(modal, cell, rawValue) {
        const newValue = String(rawValue ?? '').trim();
        const entryHostEl = modal?.querySelector('#stj_cell_modal_entry_host');
        const entryEl =
            entryHostEl?.querySelector('.world_entry[uid]') ||
            entryHostEl?._movedEntryEl ||
            null;
    
        if (entryEl) {
            const commentField = entryEl.querySelector(
                'input[name="comment"], textarea[name="comment"], .world_entry_comment input, .world_entry_comment textarea'
            );
            if (commentField && commentField.value !== newValue) {
                commentField.value = newValue;
                commentField.dispatchEvent(new Event('input', { bubbles: true }));
                commentField.dispatchEvent(new Event('change', { bubbles: true }));
                if (window.$) {
                    try { window.$(commentField).trigger('input').trigger('change'); } catch (_) {}
                }
            }
    
            const keyFields = Array.from(entryEl.querySelectorAll(
                'textarea[name="key"], textarea[name="keys"], input[name="key"], input[name="keys"]'
            ));
            for (const kf of keyFields) {
                if (kf.value !== newValue) {
                    kf.value = newValue;
                    kf.dispatchEvent(new Event('input', { bubbles: true }));
                    kf.dispatchEvent(new Event('change', { bubbles: true }));
                    if (window.$) {
                        try { window.$(kf).trigger('input').trigger('change'); } catch (_) {}
                    }
                }
            }
        }
    
        if (cell) {
            const oldKw = (getCellKeyword(cell) || '').trim();
            cell.dataset.keyword = newValue;
            cell.setAttribute('data-keyword', newValue);
    
            const labelTargets = cell.querySelectorAll(
                '.stj-cell-keyword, .stj-node-title, .stj-cell-title, [data-role="keyword"]'
            );
            if (labelTargets.length > 0) {
                labelTargets.forEach((el) => {
                    if (el.children.length === 0) el.textContent = newValue;
                });
            } else if (cell.children.length === 0) {
                cell.textContent = newValue;
            }
    
            const uid = getCellUid(cell);
            const worldName = getCharacterWorldInfoName();
            if (worldName && uid && oldKw && newValue && oldKw !== newValue && window.LorebookExpansion) {
                try {
                    const prevData = window.LorebookExpansion.getDataFor(worldName, uid, { comment: oldKw, keys: [oldKw] });
                    const hasMeaningfulData =
                        Boolean(prevData?.img_prompt) ||
                        Boolean(prevData?.negative_prompt) ||
                        (Array.isArray(prevData?.choices) && prevData.choices.length > 0) ||
                        (Array.isArray(prevData?.variables) && prevData.variables.length > 0);
                    if (hasMeaningfulData) {
                        window.LorebookExpansion.setDataFor(worldName, uid, { comment: newValue, keys: [newValue] }, prevData);
                    }
                } catch (_) {}
            }
        }
    }
    
    // stj_editor.js 内の bindCellModalCommentEditor 関数を以下のように完全に置き換える
    function bindCellModalCommentEditor(modal, cell) {
        const textarea = ensureCellModalCommentHeaderEditor(modal);
        if (!textarea) return;
        
        // 初期値の設定
        const entryHostEl = modal.querySelector('#stj_cell_modal_entry_host');
        const entryEl = entryHostEl?.querySelector('.world_entry[uid]') || entryHostEl?._movedEntryEl || null;
        const entryCommentVal = entryEl?.querySelector('input[name="comment"], textarea[name="comment"], .world_entry_comment input, .world_entry_comment textarea')?.value;
        const initialValue = (entryCommentVal || getCellKeyword(cell) || '').trim();
        
        textarea.value = initialValue;
    
        // ★ 入力中のDOM表示のみを更新するハンドラ（保存処理は一切行わない）
        const onInput = () => {
            const rawValue = textarea.value;
            if (cell) {
                cell.dataset.keyword = rawValue;
                cell.setAttribute('data-keyword', rawValue);
                const labelTargets = cell.querySelectorAll(
                    '.stj-cell-keyword, .stj-node-title, .stj-cell-title, [data-role="keyword"]'
                );
                if (labelTargets.length > 0) {
                    labelTargets.forEach((el) => {
                        if (el.children.length === 0) el.textContent = rawValue;
                    });
                } else if (cell.children.length === 0) {
                    cell.textContent = rawValue;
                }
            }
        };
    
        // 既存のリスナーを解除
        if (textarea._stjCommentInputHandler) {
            textarea.removeEventListener('input', textarea._stjCommentInputHandler);
        }
        
        // ★ 新しいリスナーを登録（input のみ。change や blur は登録しない）
        textarea._stjCommentInputHandler = onInput;
        textarea.addEventListener('input', onInput);
    }

    function ensureCellModalInnerTextPoleStyle(modal) {
        if (!modal) return;
        const styleId = 'stj_cell_modal_inner_text_pole_style';
        let styleEl = document.getElementById(styleId);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = styleId;
            document.head.appendChild(styleEl);
        }
        styleEl.textContent = `
            #stj_cell_modal :not(#stj_cell_modal_comment_wrap) > .text_pole,
            #stj_cell_modal #stj_cell_modal_entry_host .text_pole,
            #stj_cell_modal .stj-cell-modal-body .text_pole,
            #stj_cell_modal .lbe-section .text_pole {
                background-color: var(--black30a) !important;
                color: var(--SmartThemeBodyColor) !important;
                border: 1px solid var(--SmartThemeBorderColor) !important;
                border-radius: 5px !important;
                font-family: var(--mainFontFamily) !important;
                padding: 3px 5px !important;
                margin: 5px 0 !important;
                margin-top: 5px !important;
                margin-bottom: 5px !important;
                height: fit-content !important;
                font-size: calc(var(--exp-scale, 1) * 18px) !important;
            }
        `;
    }

    let _cellModalDraftSnapshot = null;
    let _cellModalIsApplying = false;
    
    function captureCellModalSnapshot(modal) {
        if (!modal) return null;
        const host = modal.querySelector('#stj_cell_modal_entry_host');
        const commentTa = modal.querySelector('#stj_cell_modal_comment_wrap textarea[name="comment"]');
    
        const fields = [];
        if (host) {
            host.querySelectorAll('input, textarea, select').forEach((el, idx) => {
                const key = el.name || el.id || `idx_${idx}`;
                if (el.type === 'checkbox' || el.type === 'radio') {
                    fields.push({ el, key, type: 'check', checked: el.checked });
                } else {
                    fields.push({ el, key, type: 'val', value: el.value });
                }
            });
        }
    
        return {
            commentValue: commentTa ? commentTa.value : '',
            fields,
        };
    }
    
    function restoreCellModalSnapshot(modal, snapshot) {
        if (!modal || !snapshot) return;
        const host = modal.querySelector('#stj_cell_modal_entry_host');
    
        for (const item of snapshot.fields || []) {
            if (!item.el || !host || !host.contains(item.el)) continue;
            if (item.type === 'check') {
                if (item.el.checked !== item.checked) {
                    item.el.checked = item.checked;
                    item.el.dispatchEvent(new Event('change', { bubbles: true }));
                }
            } else if (item.el.value !== item.value) {
                item.el.value = item.value;
                item.el.dispatchEvent(new Event('input', { bubbles: true }));
                item.el.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
    
        const commentTa = modal.querySelector('#stj_cell_modal_comment_wrap textarea[name="comment"]');
        if (commentTa && commentTa.value !== snapshot.commentValue) {
            commentTa.value = snapshot.commentValue;
        }
    }

    // モーダル内で変更があったかを記録するフラグ
    let _cellModalHasPendingChanges = false;
    let _cellModalSavedLexSnapshot = null;
    
    function captureFullCellModalState(modal, cell) {
        const baseSnap = captureCellModalSnapshot(modal);
        let lexData = null;
        try {
            const uid = getCellUid(cell);
            const kw = getCellKeyword(cell).trim();
            const worldName = getCharacterWorldInfoName();
            if (worldName && window.LorebookExpansion?.getDataFor) {
                lexData = JSON.parse(JSON.stringify(
                    window.LorebookExpansion.getDataFor(worldName, uid, { comment: kw, keys: [kw] }) || {}
                ));
            }
        } catch (_) { /* ignore */ }
    
        return {
            baseSnap,
            lexData,
        };
    }
    
    function restoreFullCellModalState(modal, cell, fullSnap) {
        if (!fullSnap) return;
        if (fullSnap.baseSnap && modal) {
            const host = modal.querySelector('#stj_cell_modal_entry_host');
            for (const item of fullSnap.baseSnap.fields || []) {
                if (!item?.el || !host || !host.contains(item.el)) continue;
                if (item.type === 'check') {
                    item.el.checked = item.checked;
                } else {
                    item.el.value = item.value;
                }
            }
            const commentTa = modal.querySelector('#stj_cell_modal_comment_wrap textarea[name="comment"]');
            if (commentTa) {
                commentTa.value = fullSnap.baseSnap.commentValue;
            }
        }
    
        try {
            const uid = getCellUid(cell);
            const kw = getCellKeyword(cell).trim();
            const worldName = getCharacterWorldInfoName();
            if (worldName && fullSnap.lexData && window.LorebookExpansion?.setDataFor) {
                window.LorebookExpansion.setDataFor(
                    worldName,
                    uid,
                    { comment: kw, keys: [kw] },
                    fullSnap.lexData
                );
            }
        } catch (_) { /* ignore */ }
    }

    function restoreWildcardTextareaValue(textarea, char) {
        if (!textarea || !char) return;
        textarea.dataset.stjInitializing = '1';
        try {
            const stjSettings = getExtensionSettings();
            const existingText = serializeWildcardForTextarea(char, stjSettings._wildcardRawByChar);
            setNativeTextareaValue(textarea, existingText || '');
            textarea.dataset.stjUserEdited = '0';
        } finally {
            setTimeout(() => {
                delete textarea.dataset.stjInitializing;
            }, 0);
        }
    }
    
    function attachWildcardTextareaHandlers(textarea, char) {
        if (!textarea || !char) return;
        if (textarea.dataset.stjCleanSaveBound === '1') return;
        textarea.dataset.stjCleanSaveBound = '1';
    
        let saveTimer = null;
    
        const isLocked = () =>
            textarea.dataset.stjAutoTyping === '1' ||
            textarea.dataset.stjInitializing === '1';
    
        const onInput = () => {
            if (isLocked()) return;
            textarea.dataset.stjUserEdited = '1';
            syncWildcardMemoryImmediate(char, textarea.value);
            clearTimeout(saveTimer);
    
            const isBlank = textarea.value.trim().length === 0;
            const delay = isBlank ? 400 : 250;
    
            saveTimer = setTimeout(() => {
                if (isLocked()) return;
                textarea.dataset.stjUserEdited = '0';
                saveWildcardFromTextarea(textarea, char);
            }, delay);
        };
    
        const onCommit = () => {
            clearTimeout(saveTimer);
            if (isLocked()) return;
            if (textarea.dataset.stjUserEdited !== '1' && textarea.value.trim().length === 0) {
                return;
            }
            textarea.dataset.stjUserEdited = '0';
            syncWildcardMemoryImmediate(char, textarea.value);
            saveWildcardFromTextarea(textarea, char);
        };
    
        textarea.addEventListener('input', onInput);
        textarea.addEventListener('change', onCommit);
        textarea.addEventListener('blur', onCommit);
    }
    
    function resetWildcardTextareaHeight(textarea) {
        if (!textarea) return;
        textarea.style.removeProperty('height');
        textarea.style.removeProperty('min-height');
        textarea.style.removeProperty('max-height');
    }
    
    function expandWildcardTextareaHeight(textarea) {
        if (!textarea) return;
    
        // 累積倍増を防ぐため、毎回基準サイズへリセットしてから固定値を設定する
        resetWildcardTextareaHeight(textarea);
        textarea.style.setProperty('min-height', '280px', 'important');
        textarea.style.setProperty('height', '36vh', 'important');
        textarea.style.setProperty('max-height', '65vh', 'important');
        textarea.style.setProperty('resize', 'vertical', 'important');
    }
    
    function ensureCellModalWildcardStyles() {
        if (document.getElementById('stj-cell-wildcard-btn-style')) return;
        const style = document.createElement('style');
        style.id = 'stj-cell-wildcard-btn-style';
        style.textContent = `
            #stj_cell_modal #stj_cell_wildcard_btn {
                height: calc(var(--exp-scale, 1) * 28px);
                padding: 0 10px;
                background: #700;
                color: #fff;
                border: 1px solid #fff;
                border-radius: 4px;
                font-size: calc(var(--exp-scale, 1) * 14px);
                font-weight: bold;
                cursor: pointer;
                white-space: nowrap;
                transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
            }
            #stj_cell_modal #stj_cell_wildcard_btn:hover {
                background: #b91c1c !important;
                color: #fef08a !important;
                border-color: #fef08a !important;
            }
            #stj_cell_modal #stj_cell_wildcard_btn.is-open {
                background: #991b1b;
                border-color: #fde047;
            }
            #stj_cell_modal #stj_cell_wildcard_inline_host #rpw-textarea,
            #stj_cell_modal #stj_cell_wildcard_inline_host textarea {
                min-height: 280px !important;
                height: 36vh !important;
                max-height: 65vh !important;
                resize: vertical !important;
            }
        `;
        document.head.appendChild(style);
    }
    
    function syncCellModalWildcardPlacement(modal) {
        if (!modal) return;
        ensureCellModalWildcardStyles();
    
        const host = modal.querySelector('#stj_cell_modal_entry_host');
        if (!host) return;
    
        const templateRow = host.querySelector('.lbe-template-row');
        const resolutionSelect = host.querySelector('.lbe-resolution-select');
        const delBtn = templateRow?.querySelector('.lbe-template-del');
        const addBtn = templateRow?.querySelector('.lbe-template-add');
    
        let wcWrap = host.querySelector('#stj_cell_modal_wildcard_wrap');
        let inlineHost = host.querySelector('#stj_cell_wildcard_inline_host');
    
        if (!wcWrap) {
            wcWrap = document.createElement('span');
            wcWrap.id = 'stj_cell_modal_wildcard_wrap';
            wcWrap.style.cssText = 'display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto;';
    
            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.id = 'stj_cell_wildcard_btn';
            toggleBtn.className = 'menu_button';
            toggleBtn.textContent = 'wildcard';
    
            inlineHost = document.createElement('div');
            inlineHost.id = 'stj_cell_wildcard_inline_host';
            inlineHost.style.cssText = 'display: none; width: 100%; margin: 6px 0; padding: 6px; background: rgba(0,0,0,0.35); border: 1px solid #700; border-radius: 6px; box-sizing: border-box;';
    
            toggleBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
            
                const rpwModal = document.getElementById('rpw-modal');
                const isOpen = !!(
                    rpwModal &&
                    rpwModal.dataset.stjExternalWindow === '1' &&
                    rpwModal.style.display !== 'none'
                );
            
                if (isOpen) {
                    closeWildcardExternalWindow();
                } else {
                    openWildcardExternalWindow();
                }
            });
    
            wcWrap.appendChild(toggleBtn);
        }
    
        if (templateRow) {
            if (delBtn && delBtn.parentElement === templateRow) {
                delBtn.insertAdjacentElement('afterend', wcWrap);
            } else if (addBtn && addBtn.parentElement === templateRow) {
                addBtn.insertAdjacentElement('afterend', wcWrap);
            } else if (resolutionSelect && resolutionSelect.parentElement === templateRow) {
                templateRow.insertBefore(wcWrap, resolutionSelect);
            } else {
                templateRow.appendChild(wcWrap);
            }
    
            if (!inlineHost) {
                inlineHost = document.createElement('div');
                inlineHost.id = 'stj_cell_wildcard_inline_host';
                inlineHost.style.cssText = 'display: none; width: 100%; margin: 6px 0; padding: 6px; background: rgba(0,0,0,0.35); border: 1px solid #700; border-radius: 6px; box-sizing: border-box;';
            }
            if (templateRow.nextElementSibling !== inlineHost) {
                templateRow.insertAdjacentElement('afterend', inlineHost);
            }
        } else if (resolutionSelect && resolutionSelect.parentElement) {
            resolutionSelect.parentElement.insertBefore(wcWrap, resolutionSelect);
            if (inlineHost && resolutionSelect.parentElement.nextElementSibling !== inlineHost) {
                resolutionSelect.parentElement.insertAdjacentElement('afterend', inlineHost);
            }
        }
    }

    async function executeCellEntryDeletion(cell, { closeModalIfOpen = true } = {}) {
        if (!cell) return false;
    
        const uid = getCellUid(cell);
        const kw = getCellKeyword(cell).trim();
        const worldName = getCharacterWorldInfoName();
    
        if (!worldName || !uid) {

            const ctx = getSTContext();
            
            try {
                if (worldName && typeof window.STJEditor?.forceSyncCache === 'function') {
                    const response = await fetch('/api/worldinfo/get', {
                        method: 'POST',
                        headers: typeof ctx?.getRequestHeaders === 'function'
                            ? ctx.getRequestHeaders()
                            : { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ name: worldName }),
                        cache: 'no-store',
                    });
            
                    if (response.ok) {
                        const data = await response.json();
            
                        if (data?.entries) {
                            await window.STJEditor.forceSyncCache(worldName);
                        }
                    }
                }
            } catch (error) {
                
            }
            
            window.toastr?.warning?.(_t('stj.delete.missing_info', 'エントリ情報が取得できません'));
            return false;
        }
    
        const findCreatingOverlayTemplate = () => {
            const byIdOrClass = document.querySelector(
                '#stj_creating_overlay, #stj_create_overlay, .stj-creating-overlay, .stj_creating_overlay'
            );
            if (byIdOrClass) return byIdOrClass;
    
            const allEls = Array.from(document.querySelectorAll('div, span, p, section'));
            for (const el of allEls) {
                if (el.id === 'stj_deleting_overlay') continue;
                if (el.children.length > 2) continue;
                const txt = (el.textContent || '').trim();
                if (txt.includes('新規エントリ作成中')) {
                    return el;
                }
            }
            return null;
        };
    
        const showDeletingOverlay = () => {
            let overlay = document.getElementById('stj_deleting_overlay');
            if (!overlay) {
                overlay = document.createElement('div');
                overlay.id = 'stj_deleting_overlay';
                overlay.setAttribute('role', 'status');
                overlay.setAttribute('aria-live', 'assertive');
                document.body.appendChild(overlay);
            }
    
            const tpl = findCreatingOverlayTemplate();
            if (tpl) {
                const cs = window.getComputedStyle(tpl);
                const rect = tpl.getBoundingClientRect();
                const propsToCopy = [
                    'position', 'top', 'left', 'right', 'bottom',
                    'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
                    'margin', 'padding', 'border', 'borderRadius',
                    'background', 'backgroundColor', 'backdropFilter', 'boxShadow',
                    'color', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle',
                    'lineHeight', 'letterSpacing', 'textAlign',
                    'display', 'flexDirection', 'alignItems', 'justifyContent', 'gap',
                    'pointerEvents', 'userSelect', 'cursor',
                ];
                for (const prop of propsToCopy) {
                    const val = cs[prop];
                    if (val && val !== '' && val !== 'none' && val !== 'auto') {
                        overlay.style[prop] = val;
                    } else if (prop === 'pointerEvents' || prop === 'display') {
                        overlay.style[prop] = val;
                    }
                }
                if (cs.display === 'none' || !cs.display) {
                    overlay.style.display = 'flex';
                    overlay.style.alignItems = cs.alignItems && cs.alignItems !== 'normal' ? cs.alignItems : 'center';
                    overlay.style.justifyContent = cs.justifyContent && cs.justifyContent !== 'normal' ? cs.justifyContent : 'center';
                }
                if (!cs.position || cs.position === 'static') {
                    overlay.style.position = 'fixed';
                    overlay.style.inset = '0';
                }
                if (rect.width > 0 && rect.height > 0 && cs.position !== 'fixed') {
                    overlay.style.width = `${Math.round(rect.width)}px`;
                    overlay.style.height = `${Math.round(rect.height)}px`;
                }
                const tplZ = parseInt(cs.zIndex, 10);
                overlay.style.zIndex = String(Number.isFinite(tplZ) ? Math.max(tplZ, 2147483000) : 2147483000);
            } else {
                overlay.style.cssText = [
                    'position: fixed',
                    'inset: 0',
                    'width: 100vw',
                    'height: 100vh',
                    'z-index: 2147483000',
                    'display: flex',
                    'align-items: center',
                    'justify-content: center',
                    'background: rgba(0, 0, 0, 0.45)',
                    'color: #ffffff',
                    'font-size: 16px',
                    'font-weight: 600',
                    'pointer-events: auto',
                    'user-select: none',
                ].join(';');
            }
    
            overlay.style.pointerEvents = 'auto';
            overlay.textContent = _t('stj.delete.in_progress', 'エントリ削除中…');
    
            const blockEvent = (ev) => {
                if (!document.getElementById('stj_deleting_overlay')) return;
                ev.stopPropagation();
                ev.preventDefault();
            };
            if (!overlay._stjBlockersAttached) {
                overlay._stjBlockersAttached = true;
                ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel'].forEach((evtName) => {
                    overlay.addEventListener(evtName, blockEvent, { capture: true });
                });
                const keyBlocker = (ev) => {
                    if (!document.getElementById('stj_deleting_overlay')) return;
                    ev.stopPropagation();
                    ev.preventDefault();
                };
                overlay._stjKeyBlocker = keyBlocker;
                document.addEventListener('keydown', keyBlocker, { capture: true });
            }
        };
    
        const hideDeletingOverlay = () => {
            const overlay = document.getElementById('stj_deleting_overlay');
            if (!overlay) return;
            if (overlay._stjKeyBlocker) {
                document.removeEventListener('keydown', overlay._stjKeyBlocker, { capture: true });
            }
            overlay.remove();
        };
    
        const waitUntilCellRemovedFromTree = (targetCell, targetUid, targetKw, timeoutMs = 6000) => new Promise((resolve) => {
            const isCellGone = () => {
                const treeRoot = document.querySelector('#stj_export_modal') || document.body;
                if (targetCell && targetCell.isConnected && treeRoot.contains(targetCell)) {
                    return false;
                }
                if (targetUid) {
                    const byUid = treeRoot.querySelector(`[data-uid="${CSS.escape(String(targetUid))}"]`);
                    if (byUid && byUid.isConnected) return false;
                }
                if (targetKw) {
                    const cells = Array.from(treeRoot.querySelectorAll('.stj-tree-cell, [data-keyword]'));
                    const matched = cells.some((c) => {
                        if (!c.isConnected) return false;
                        const cKw = (c.dataset?.keyword || c.textContent || '').trim();
                        return cKw === targetKw;
                    });
                    if (matched) return false;
                }
                return true;
            };
    
            if (isCellGone()) {
                resolve(true);
                return;
            }
    
            let done = false;
            const finish = (val) => {
                if (done) return;
                done = true;
                observer.disconnect();
                clearInterval(poll);
                clearTimeout(timer);
                resolve(val);
            };
    
            const observer = new MutationObserver(() => {
                if (isCellGone()) finish(true);
            });
            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'style', 'data-uid', 'data-keyword'],
            });
    
            const poll = setInterval(() => {
                if (isCellGone()) finish(true);
            }, 30);
    
            const timer = setTimeout(() => {
                finish(isCellGone());
            }, timeoutMs);
        });
    
        const findOfficialOkButton = () => {
            const candidates = Array.from(document.querySelectorAll(
                '#dialogue_popup_ok, .popup-button-ok, button.ok, [data-result="ok"], .swal2-confirm'
            ));
            for (const btn of candidates) {
                if (!btn || btn.disabled) continue;
                if (btn.closest('#stj_confirm_dialog') || btn.closest('#stj_cell_modal') || btn.closest('#stj_export_modal')) {
                    continue;
                }
                const rect = btn.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) continue;
                const cs = window.getComputedStyle(btn);
                if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0) {
                    continue;
                }
                return btn;
            }
            return null;
        };
    
        const hasVisibleOfficialDialog = () => {
            const nodes = Array.from(document.querySelectorAll(
                '#dialogue_popup, .popup, dialog[open], [role="dialog"]'
            ));
            return nodes.some((el) => {
                if (!el || el.id === 'stj_confirm_dialog' || el.id === 'stj_cell_modal' || el.id === 'stj_export_modal') {
                    return false;
                }
                if (el.closest('#stj_confirm_dialog') || el.closest('#stj_cell_modal')) {
                    return false;
                }
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) return false;
                const cs = window.getComputedStyle(el);
                return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0;
            });
        };
    
        const pressOkButton = (btn) => {
            if (!btn) return;
            try { btn.focus({ preventScroll: true }); } catch (_) {}
            try { btn.click(); } catch (_) {}
            if (window.$) {
                try { window.$(btn).trigger('click'); } catch (_) {}
            }
        };
    
        const waitAndAutoConfirmOfficialDialog = (timeoutMs = 5000) => new Promise((resolve) => {
            let settled = false;
            let clicked = false;
            let pollTimer = null;
            let timeoutId = null;
            let observer = null;
    
            const finish = (result) => {
                if (settled) return;
                settled = true;
                if (observer) {
                    try { observer.disconnect(); } catch (_) {}
                }
                if (pollTimer) clearInterval(pollTimer);
                if (timeoutId) clearTimeout(timeoutId);
                resolve(result);
            };
    
            const tick = () => {
                if (settled) return;
                const visible = hasVisibleOfficialDialog();
                if (clicked && !visible) {
                    finish(true);
                    return;
                }
                const okBtn = findOfficialOkButton();
                if (okBtn) {
                    clicked = true;
                    pressOkButton(okBtn);
                }
            };
    
            observer = new MutationObserver(() => tick());
            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'style', 'open', 'hidden', 'disabled'],
            });
    
            pollTimer = setInterval(tick, 20);
            timeoutId = setTimeout(() => finish(clicked), timeoutMs);
            tick();
        });
    
        showDeletingOverlay();
    
        try {
            const entryHostEl = currentCellModal?.querySelector?.('#stj_cell_modal_entry_host');
            const officialDeleteBtn =
                (closeModalIfOpen ? entryHostEl?.querySelector('.delete_entry_button') : null) ||
                (closeModalIfOpen ? entryHostEl?._movedEntryEl?.querySelector('.delete_entry_button') : null) ||
                document.querySelector(`#world_popup .world_entry[uid="${escapeCssAttrValue(uid)}"] .delete_entry_button`);
    
            const officialPromise = waitAndAutoConfirmOfficialDialog(5000);
    
            if (officialDeleteBtn) {
                officialDeleteBtn.click();
                if (window.$) {
                    try { window.$(officialDeleteBtn).trigger('click'); } catch (_) {}
                }
            }
    
            const passed = await officialPromise;
            if (!passed && typeof stjDeleteWorldEntryDirect === 'function') {
                await stjDeleteWorldEntryDirect(uid, kw);
            }
    
            await new Promise((r) => setTimeout(r, 200));
            if (kw) _explicitlyDeletedKeys.add(kw);
    
            if (closeModalIfOpen && currentCellModal) {
                if (entryHostEl) {
                    delete entryHostEl._movedEntryEl;
                    delete entryHostEl._sourceEntryEl;
                    delete entryHostEl._entryPlaceholder;
                    delete entryHostEl._syncEntry;
                    entryHostEl.innerHTML = '';
                    entryHostEl.style.display = 'none';
                }
                closeCellModal(false);
            }
    
            const charName =
                document.getElementById('stj_char_name_display')?.textContent?.trim() ||
                detectCharacterNameFromDOM() ||
                '';
    
            const cellGonePromise = waitUntilCellRemovedFromTree(cell, uid, kw, 6000);

            if (charName) {
                await syncEditorWithLatestLorebook(charName);
                scheduleUnifiedBundleExport(charName, 800);
            }
    
            cell.remove();
            runLiveTest();
            _stjScheduleTreeLayout();
    
            await cellGonePromise;
            return true;
        } catch (err) {
            console.error('[STJ Editor] エントリ削除エラー:', err);
            window.toastr?.error?.(_t('stj.delete.error', '削除処理に失敗しました'));
            return false;
        } finally {
            hideDeletingOverlay();
        }
    }
    
    window.STJDeleteCellDirectly = async function (cell) {
        return await executeCellEntryDeletion(cell, { closeModalIfOpen: false });
    };
    
    function createCellModal() {
        const modal = document.createElement('div');
        modal.id = 'stj_cell_modal';
        modal.className = 'stj-cell-modal';
        modal.innerHTML = `
            <div class="stj-cell-modal-content">
                <div class="stj-cell-modal-header">
                    <button type="button" class="stj-cell-modal-apply">${_t('stj.cell_modal.apply', '決定')}</button>
                    <button type="button" class="stj-cell-modal-cancel">${_t('stj.cell_modal.cancel', 'キャンセル')}</button>
                    <div class="stj-cell-modal-keyword-display" id="stj_cell_modal_keyword_display"></div>
                    <button type="button" id="stj_cell_modal_delete" class="stj-cell-modal-delete interactable" title="世界情報エントリを削除" data-i18n="[title]Delete world info entry" role="button" tabindex="0">delete🗑</button>
                </div>
                <div class="stj-cell-modal-entry-host" id="stj_cell_modal_entry_host" style="display: block; height: 35%;"></div>
                <div class="stj-cell-modal-grid"></div>
            </div>
        `;

        if (!document.getElementById('stj-cell-keyword-style')) {
            const s = document.createElement('style');
            s.id = 'stj-cell-keyword-style';
            s.textContent = `
                /* ★ 追加: 空のキーワードを持つセルを非表示・クリック不能にする */
                #stj_keywords_container .stj-keyword-item[data-keyword=""],
                #stj_keywords_container .stj-keyword-item:not([data-keyword]) {
                    display: none !important;
                    pointer-events: none !important;
                    visibility: collapse !important;
                }
                
                #stj_keywords_container.stj-tree-mode {
                    --stj-tree-scale: var(--exp-scale, 1);
                    position: relative;
                }
                #stj_keywords_container.stj-tree-mode {
                    --stj-tree-scale: var(--exp-scale, 1);
                    position: relative;
                }
                #stj_keywords_container.stj-tree-mode .stj-tree-svg {
                    transform-origin: top left;
                }
                .stj-info-panel {
                    display: none !important;
                }
                #stj_keywords_container.stj-tree-mode .stj-tree-top-left-modes {
                    position: absolute !important;
                    left: calc(var(--stj-tree-scale, 1) * 12px) !important;
                    top: calc(var(--stj-tree-scale, 1) * 12px) !important;
                    z-index: 5;
                    display: flex !important;
                    flex-direction: column !important;
                    gap: calc(var(--stj-tree-scale, 1) * 6px) !important;
                }
                #stj_keywords_container.stj-tree-mode .stj-tree-top-left-modes .stj-special-pair {
                    display: flex !important;
                    flex-direction: column !important;
                    align-items: flex-start !important;
                    gap: calc(var(--stj-tree-scale, 1) * 2px) !important;
                    width: calc(var(--stj-tree-scale, 1) * 160px) !important;
                }
                #stj_keywords_container.stj-tree-mode .stj-tree-top-left-modes .stj-special-preview,
                #stj_keywords_container.stj-tree-mode .stj-tree-top-left-modes .stj-image-preview {
                    width: calc(var(--stj-tree-scale, 1) * 160px) !important;
                    height: calc(var(--stj-tree-scale, 1) * 160px) !important;
                    min-width: 0 !important;
                    min-height: 0 !important;
                    max-width: calc(var(--stj-tree-scale, 1) * 160px) !important;
                    max-height: calc(var(--stj-tree-scale, 1) * 160px) !important;
                }
                #stj_keywords_container.stj-tree-mode .stj-tree-top-left-modes .stj-special-label {
                    font-size: calc(var(--stj-tree-scale, 1) * 10px) !important;
                    line-height: 1.2 !important;
                }
                .stj-tree-bottom-left-other {
                    position: absolute;
                    left: calc(var(--stj-tree-scale, 1) * 12px);
                    z-index: 5;
                    display: flex;
                    flex-direction: row;
                    align-items: flex-end;
                    flex-wrap: wrap;
                    gap: calc(var(--stj-tree-scale, 1) * 8px);
                }
                #stj_keywords_container.stj-tree-mode .stj-keyword-item {
                    box-sizing: border-box;
                    font-size: calc(var(--stj-tree-scale, 1) * 14px) !important;
                }
                #stj_keywords_container.stj-tree-mode .stj-keyword-display {
                    padding: calc(var(--stj-tree-scale, 1) * 4px) calc(var(--stj-tree-scale, 1) * 6px);
                    font-size: calc(var(--stj-tree-scale, 1) * 13px) !important;
                    line-height: 1.25 !important;
                    word-break: break-word;
                }
                #stj_keywords_container.stj-tree-mode .stj-preview-text {
                    font-size: calc(var(--stj-tree-scale, 1) * 13px) !important;
                }
                #stj_cell_modal .stj-cell-modal-content {
                    display: flex !important;
                    flex-direction: column !important;
                    width: calc(var(--stj-cell-modal-base-w, 90vh) * 1.35) !important;
                    max-width: 96vw !important;
                    height: calc(var(--stj-cell-modal-base-h, 86vh) * 1.15) !important;
                    max-height: 96vh !important;
                    overflow: hidden;
                }
                #stj_cell_modal .stj-cell-modal-header,
                .stj-cell-modal-header {
                    height: calc(var(--exp-scale, 1) * 36px);
                    min-height: calc(var(--exp-scale, 1) * 30px);
                    max-height: calc(var(--exp-scale, 1) * 60px);
                    display: flex !important;
                    flex-direction: row !important;
                    flex-wrap: nowrap !important;
                    align-items: center !important;
                    gap: calc(var(--exp-scale, 1) * 6px);
                    padding: 0 calc(var(--exp-scale, 1) * 8px);
                    background: #333;
                    border-bottom: 1px solid #4a5568;
                    width: 100%;
                    flex-shrink: 0;
                    position: relative;
                }
                #stj_cell_modal .stj-cell-modal-entry-host {
                    display: block !important;
                    width: 100%;
                    height: 43% !important;
                    min-height: 0;
                    overflow-y: auto;
                    margin: 0px;
                    padding: 1px;
                    border: 1px solid rgba(255, 255, 255, 0.2);
                    border-radius: 6px;
                    background: rgba(0, 0, 0, 0.25);
                    box-sizing: border-box;
                    flex: 0 0 43% !important;
                }
                .stj-cell-modal-apply {
                    height: calc(var(--exp-scale, 1) * 36px);
                    padding: 0 calc(var(--exp-scale, 1) * 8px);
                    background: #e0e0e0;
                    color: #000;
                    border: 1px solid #aaa;
                    border-radius: calc(var(--exp-scale, 1) * 4px);
                    cursor: pointer;
                    font-size: calc(var(--exp-scale, 1) * 18px);
                    font-weight: bold;
                    flex-shrink: 0;
                }
                .stj-cell-modal-cancel {
                    height: calc(var(--exp-scale, 1) * 36px);
                    padding: 0 calc(var(--exp-scale, 1) * 8px);
                    background: #4a5568;
                    color: white;
                    border: 1px solid #718096;
                    border-radius: calc(var(--exp-scale, 1) * 4px);
                    cursor: pointer;
                    font-size: calc(var(--exp-scale, 1) * 18px);
                    font-weight: bold;
                    flex-shrink: 0;
                }
                #stj_cell_modal #stj_cell_modal_delete,
                .stj-cell-modal-delete {
                    filter: none !important;
                    -webkit-filter: none !important;
                    grayscale: 0 !important;
                    height: calc(var(--exp-scale, 1) * 36px);
                    padding: 0 calc(var(--exp-scale, 1) * 10px);
                    background: rgba(255, 255, 255, 1.0);
                    color: #ff0000 !important;
                    border: 3px solid #ff0000;
                    border-radius: calc(var(--exp-scale, 1) * 4px);
                    cursor: pointer;
                    font-size: calc(var(--exp-scale, 1) * 16px);
                    font-weight: bold;
                    flex-shrink: 0;
                    margin-left: auto;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    white-space: nowrap;
                }
                #stj_cell_modal #stj_cell_modal_delete:hover,
                .stj-cell-modal-delete:hover {
                    background: #ff0000 !important;
                    color: #ffffff !important;
                    border-color: #ffffff !important;
                }
                .lbe-variable-row {
                    display: flex;
                    gap: 6px;
                    align-items: center;
                    width: 100%;
                    max-width: 100%;
                    box-sizing: border-box;
                    flex-wrap: nowrap;
                    height: calc(var(--exp-scale, 1) * 28px);
                }
                #stj_cell_modal .stj-cell-modal-entry-host .world_entry {
                    display: block !important;
                    width: 100%;
                    height: auto !important;
                    max-height: none !important;
                }
                #stj_cell_modal .stj-cell-modal-entry-host .world_entry > *:not(.drag-handle):not(.inline-drawer-header) {
                    visibility: visible !important;
                    opacity: 1 !important;
                    height: auto !important;
                    max-height: none !important;
                }
                #stj_cell_modal .stj-cell-modal-entry-host .inline-drawer-content,
                #stj_cell_modal .stj-cell-modal-entry-host .world_entry_edit,
                #stj_cell_modal .stj-cell-modal-entry-host .world_entry_form {
                    display: block !important;
                    visibility: visible !important;
                    opacity: 1 !important;
                    height: auto !important;
                    max-height: none !important;
                    overflow: visible !important;
                }
                #stj_cell_modal .stj-cell-modal-entry-host .lbe-extras-panel {
                    height: auto !important;
                    max-height: none !important;
                    overflow: visible !important;
                }
                #stj_cell_modal .stj-cell-modal-entry-host .world_entry.lbe-extras-collapsed .lbe-extras-panel {
                    display: none !important;
                }
                #stj_cell_modal .stj-cell-modal-entry-host .drag-handle,
                #stj_cell_modal .stj-cell-modal-entry-host .inline-drawer-header,
                #stj_cell_modal .stj-cell-modal-entry-host [name="keywordsAndLogicBlock"] {
                    display: none !important;
                }
                #stj_cell_modal .stj-cell-modal-entry-host textarea[name="comment"] {
                    min-height: 36px;
                    line-height: 1.4;
                    resize: vertical;
                }
                #stj_cell_modal .stj-cell-modal-grid {
                    display: grid !important;
                    grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
                    flex: 1 1 auto;
                    min-height: 0;
                    overflow-y: auto;
                }
                .stj-cell-modal-keyword-display {
                    display: inline-block;
                    flex: 1 1 auto;
                    min-width: 0;
                    padding: 10px 16px;
                    margin: 0;
                    font-size: calc(var(--exp-scale, 1) * 28px);
                    font-weight: bold;
                    color: #ffffff;
                    text-align: left;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
                    -webkit-text-stroke: 4px #000000;
                    paint-order: stroke fill;
                    text-shadow:
                        -3px -3px 0 #000, 3px -3px 0 #000, -3px 3px 0 #000, 3px 3px 0 #000,
                        -3px 0 0 #000, 3px 0 0 #000, 0 -3px 0 #000, 0 3px 0 #000;
                    word-break: break-word;
                    line-height: 1.3;
                }
                .stj-cell-modal-keyword-display:empty {
                    display: none;
                }
                .lbe-label-row > .lbe-resolution-select {
                    flex: 0 0 auto;
                    width: auto;
                    min-width: 150px;
                    max-width: calc(var(--exp-scale, 1) * 300px);
                    font-size: 0.82em;
                    padding: 2px 4px;
                    box-sizing: border-box;
                }
                .lbe-label-row {
                    justify-content: flex-start;
                    width: 100%;
                    max-width: 100%;
                    box-sizing: border-box;
                    font-size: calc(var(--exp-scale, 1) * 20px);
                }
                .lbe-label-row > .lbe-label {
                    margin: 0;
                    flex: 0 1 auto;
                    min-width: 5.2vw !important;
                    overflow: hidden;
                    text-overflow: inherit;
                    white-space: nowrap;
                    font-size: calc(var(--exp-scale, 1) * 22px) !important;
                    padding: 0px 5px 0px !important;
                }
                .lbe-template-row > .lbe-template-add {
                    font-size: calc(var(--exp-scale, 1) * 16px) !important;
                }
                .lbe-template-row > .lbe-template-del {
                    font-size: calc(var(--exp-scale, 1) * 16px) !important;
                }
                .lbe-choice-add {
                    font-size: calc(var(--exp-scale, 1) * 14px) !important;
                }
                .lbe-variable-add {
                    font-size: calc(var(--exp-scale, 1) * 14px) !important;
                }
                .stj-cell-modal-delete {
                    height: calc(var(--exp-scale, 1) * 36px);
                    padding: 0 calc(var(--exp-scale, 1) * 8px);
                    background: rgba(255, 255, 255, 1.0);
                    color: #ff0000;
                    border: 4px solid #ff0000;
                    border-radius: calc(var(--exp-scale, 1) * 4px);
                    cursor: pointer;
                    font-size: calc(var(--exp-scale, 1) * 18px);
                    font-weight: bold;
                    flex-shrink: 0;
                    margin-left: auto; /* 右端に寄せる */
                }
                .stj-cell-modal-delete:hover {
                    background: rgba(255, 33, 33, 0.2);
                    color: #ffffff;
                }
                #rpw-help-modal {
                    z-index: 26100;
                }
            `;
            document.head.appendChild(s);
        }

        document.body.appendChild(modal);

        modal.querySelector('.stj-cell-modal-apply').addEventListener('click', (e) => {
            e.stopPropagation();
            applyCellModal();
        });
        modal.querySelector('.stj-cell-modal-cancel').addEventListener('click', (e) => {
            e.stopPropagation();
            closeCellModal(true);
        });
    
        modal.querySelector('#stj_cell_modal_delete').addEventListener('click', async (e) => {
            e.stopPropagation();
            e.preventDefault();
        
            if (!currentModalCell || !currentCellModal) return;
        
            const cell = currentModalCell;
            const uid = getCellUid(cell);
            const kw = getCellKeyword(cell).trim();
            const worldName = getCharacterWorldInfoName();
        
            if (!worldName || !uid) {
                window.toastr?.warning?.(_t('stj.delete.missing_info', 'エントリ情報が取得できません'));
                return;
            }
        
            const deleteButton = e.currentTarget;
            if (deleteButton.dataset.deleting === 'true') return;
            deleteButton.dataset.deleting = 'true';
        
            // 「新規エントリ作成中…」の要素を探して位置・サイズ・フォント等を完全同期するヘルパー
            const findCreatingOverlayTemplate = () => {
                const byIdOrClass = document.querySelector(
                    '#stj_creating_overlay, #stj_create_overlay, .stj-creating-overlay, .stj_creating_overlay'
                );
                if (byIdOrClass) return byIdOrClass;
        
                const allEls = Array.from(document.querySelectorAll('div, span, p, section'));
                for (const el of allEls) {
                    if (el.id === 'stj_deleting_overlay') continue;
                    if (el.children.length > 2) continue;
                    const txt = (el.textContent || '').trim();
                    if (txt.includes('新規エントリ作成中')) {
                        return el;
                    }
                }
                return null;
            };
        
            const showDeletingOverlay = () => {
                let overlay = document.getElementById('stj_deleting_overlay');
                if (!overlay) {
                    overlay = document.createElement('div');
                    overlay.id = 'stj_deleting_overlay';
                    overlay.setAttribute('role', 'status');
                    overlay.setAttribute('aria-live', 'assertive');
                    document.body.appendChild(overlay);
                }
        
                const tpl = findCreatingOverlayTemplate();
                if (tpl) {
                    const cs = window.getComputedStyle(tpl);
                    const rect = tpl.getBoundingClientRect();
                    const propsToCopy = [
                        'position', 'top', 'left', 'right', 'bottom',
                        'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
                        'margin', 'padding', 'border', 'borderRadius',
                        'background', 'backgroundColor', 'backdropFilter', 'boxShadow',
                        'color', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle',
                        'lineHeight', 'letterSpacing', 'textAlign',
                        'display', 'flexDirection', 'alignItems', 'justifyContent', 'gap',
                        'pointerEvents', 'userSelect', 'cursor',
                    ];
                    for (const prop of propsToCopy) {
                        const val = cs[prop];
                        if (val && val !== '' && val !== 'none' && val !== 'auto') {
                            overlay.style[prop] = val;
                        } else if (prop === 'pointerEvents' || prop === 'display') {
                            overlay.style[prop] = val;
                        }
                    }
                    // 「新規エントリ作成中…」が非表示状態でも表示できるよう最低限の可視化を保証
                    if (cs.display === 'none' || !cs.display) {
                        overlay.style.display = 'flex';
                        overlay.style.alignItems = cs.alignItems && cs.alignItems !== 'normal' ? cs.alignItems : 'center';
                        overlay.style.justifyContent = cs.justifyContent && cs.justifyContent !== 'normal' ? cs.justifyContent : 'center';
                    }
                    if (!cs.position || cs.position === 'static') {
                        overlay.style.position = 'fixed';
                        overlay.style.inset = '0';
                    }
                    if (rect.width > 0 && rect.height > 0 && cs.position !== 'fixed') {
                        overlay.style.width = `${Math.round(rect.width)}px`;
                        overlay.style.height = `${Math.round(rect.height)}px`;
                    }
                    const tplZ = parseInt(cs.zIndex, 10);
                    overlay.style.zIndex = String(Number.isFinite(tplZ) ? Math.max(tplZ, 2147483000) : 2147483000);
                } else {
                    // テンプレート未発見時のフォールバック（全画面操作ブロック＋中央表示）
                    overlay.style.cssText = [
                        'position: fixed',
                        'inset: 0',
                        'width: 100vw',
                        'height: 100vh',
                        'z-index: 2147483000',
                        'display: flex',
                        'align-items: center',
                        'justify-content: center',
                        'background: rgba(0, 0, 0, 0.45)',
                        'color: #ffffff',
                        'font-size: 16px',
                        'font-weight: 600',
                        'pointer-events: auto',
                        'user-select: none',
                    ].join(';');
                }
        
                // 操作を確実にブロック
                overlay.style.pointerEvents = 'auto';
                overlay.textContent = _t('stj.delete.in_progress', 'エントリ削除中…');
        
                // オーバーレイ表示中のキー・マウス操作を遮断
                const blockEvent = (ev) => {
                    if (!document.getElementById('stj_deleting_overlay')) return;
                    ev.stopPropagation();
                    ev.preventDefault();
                };
                if (!overlay._stjBlockersAttached) {
                    overlay._stjBlockersAttached = true;
                    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel'].forEach((evtName) => {
                        overlay.addEventListener(evtName, blockEvent, { capture: true });
                    });
                    const keyBlocker = (ev) => {
                        if (!document.getElementById('stj_deleting_overlay')) return;
                        ev.stopPropagation();
                        ev.preventDefault();
                    };
                    overlay._stjKeyBlocker = keyBlocker;
                    document.addEventListener('keydown', keyBlocker, { capture: true });
                }
            };
        
            const hideDeletingOverlay = () => {
                const overlay = document.getElementById('stj_deleting_overlay');
                if (!overlay) return;
                if (overlay._stjKeyBlocker) {
                    document.removeEventListener('keydown', overlay._stjKeyBlocker, { capture: true });
                }
                overlay.remove();
            };
        
            // JSON編集ツリーから該当セルが消える瞬間を待つ
            const waitUntilCellRemovedFromTree = (targetCell, targetUid, targetKw, timeoutMs = 6000) => new Promise((resolve) => {
                const isCellGone = () => {
                    const treeRoot = document.querySelector('#stj_export_modal') || document.body;
                    if (targetCell && targetCell.isConnected && treeRoot.contains(targetCell)) {
                        return false;
                    }
                    if (targetUid) {
                        const byUid = treeRoot.querySelector(`[data-uid="${CSS.escape(String(targetUid))}"]`);
                        if (byUid && byUid.isConnected) return false;
                    }
                    if (targetKw) {
                        const cells = Array.from(treeRoot.querySelectorAll('.stj-tree-cell, [data-keyword]'));
                        const matched = cells.some((c) => {
                            if (!c.isConnected) return false;
                            const cKw = (c.dataset?.keyword || c.textContent || '').trim();
                            return cKw === targetKw;
                        });
                        if (matched) return false;
                    }
                    return true;
                };
        
                if (isCellGone()) {
                    resolve(true);
                    return;
                }
        
                let done = false;
                const finish = (val) => {
                    if (done) return;
                    done = true;
                    observer.disconnect();
                    clearInterval(poll);
                    clearTimeout(timer);
                    resolve(val);
                };
        
                const observer = new MutationObserver(() => {
                    if (isCellGone()) finish(true);
                });
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['class', 'style', 'data-uid', 'data-keyword'],
                });
        
                const poll = setInterval(() => {
                    if (isCellGone()) finish(true);
                }, 30);
        
                const timer = setTimeout(() => {
                    finish(isCellGone());
                }, timeoutMs);
            });
        
            const askCustomConfirm = () => new Promise((resolve) => {
                showDeleteConfirmDialog(
                    _t(
                        'stj.confirm.delete_entry_msg',
                        'この世界情報エントリを削除しますか？\n（「はい」を押すと確認後に削除を実行します）'
                    ),
                    () => resolve(true),
                    () => resolve(false)
                );
            });
        
            const findOfficialOkButton = () => {
                const candidates = Array.from(document.querySelectorAll(
                    '#dialogue_popup_ok, .popup-button-ok, button.ok, [data-result="ok"], .swal2-confirm'
                ));
                for (const btn of candidates) {
                    if (!btn || btn.disabled) continue;
                    if (btn.closest('#stj_confirm_dialog') || btn.closest('#stj_cell_modal') || btn.closest('#stj_export_modal')) {
                        continue;
                    }
                    const rect = btn.getBoundingClientRect();
                    if (rect.width === 0 || rect.height === 0) continue;
                    const cs = window.getComputedStyle(btn);
                    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0) {
                        continue;
                    }
                    return btn;
                }
                return null;
            };
        
            const hasVisibleOfficialDialog = () => {
                const nodes = Array.from(document.querySelectorAll(
                    '#dialogue_popup, .popup, dialog[open], [role="dialog"]'
                ));
                return nodes.some((el) => {
                    if (!el || el.id === 'stj_confirm_dialog' || el.id === 'stj_cell_modal' || el.id === 'stj_export_modal') {
                        return false;
                    }
                    if (el.closest('#stj_confirm_dialog') || el.closest('#stj_cell_modal')) {
                        return false;
                    }
                    const rect = el.getBoundingClientRect();
                    if (rect.width === 0 || rect.height === 0) return false;
                    const cs = window.getComputedStyle(el);
                    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0;
                });
            };
        
            const pressOkButton = (btn) => {
                if (!btn) return;
                try { btn.focus({ preventScroll: true }); } catch (_) {}
                try { btn.click(); } catch (_) {}
                if (window.$) {
                    try { window.$(btn).trigger('click'); } catch (_) {}
                }
            };
        
            const waitAndAutoConfirmOfficialDialog = (timeoutMs = 5000) => new Promise((resolve) => {
                let settled = false;
                let clicked = false;
                let pollTimer = null;
                let timeoutId = null;
                let observer = null;
        
                const finish = (result) => {
                    if (settled) return;
                    settled = true;
                    if (observer) {
                        try { observer.disconnect(); } catch (_) {}
                    }
                    if (pollTimer) clearInterval(pollTimer);
                    if (timeoutId) clearTimeout(timeoutId);
                    resolve(result);
                };
        
                const tick = () => {
                    if (settled) return;
                    const visible = hasVisibleOfficialDialog();
                    if (clicked && !visible) {
                        finish(true);
                        return;
                    }
                    const okBtn = findOfficialOkButton();
                    if (okBtn) {
                        clicked = true;
                        pressOkButton(okBtn);
                    }
                };
        
                observer = new MutationObserver(() => tick());
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['class', 'style', 'open', 'hidden', 'disabled'],
                });
        
                pollTimer = setInterval(tick, 20);
                timeoutId = setTimeout(() => finish(clicked), timeoutMs);
                tick();
            });
        
            try {
                // ① 最初の削除確認ダイアログで「はい」が選ばれたら即座に「エントリ削除中…」を表示して操作不能化
                const confirmed = await askCustomConfirm();
                if (!confirmed) return;
                await executeCellEntryDeletion(cell, { closeModalIfOpen: true });        
            } catch (err) {
                console.error('[STJ Editor] セルモーダル削除エラー:', err);
                window.toastr?.error?.(_t('stj.delete.error', '削除処理に失敗しました'));
            } finally {
                hideDeletingOverlay();
                deleteButton.dataset.deleting = 'false';
            }
        });

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeCellModal(true);
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && modal.classList.contains('visible')) {
                closeCellModal(true);
            }
        });

        const kwInput = modal.querySelector('.stj-cell-modal-keyword');
        if (kwInput) {
            kwInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    applyCellModal();
                }
            });

            kwInput.addEventListener('input', () => {
                if (!currentModalCell) return;
                if (currentModalCell.classList.contains('stj-special-item')) return;

                const newKw = kwInput.value.trim();
                if (!newKw) {
                    kwInput.style.borderColor = '';
                    kwInput.style.boxShadow = '';
                    kwInput.title = '';
                    return;
                }

                const dup = findDuplicateKeyword(currentModalCell, newKw);
                if (dup) {
                    kwInput.style.borderColor = '#e53e3e';
                    kwInput.style.boxShadow = '0 0 0 2px rgba(229, 62, 62, 0.4)';
                    kwInput.title = '既に同じキーワードが設定されています';
                } else {
                    kwInput.style.borderColor = '';
                    kwInput.style.boxShadow = '';
                    kwInput.title = '';
                }
            });
        }

        modal.querySelector('.stj-cell-modal-grid').addEventListener('click', (e) => {
            const btn = e.target.closest('.stj-cell-modal-slot-remove');
            if (!btn) return;
            e.stopPropagation();
            e.preventDefault();
            const slot = btn.closest('.stj-cell-modal-slot');
            const fileName = slot.dataset.fileName;
            if (fileName && currentModalCell) {
                removeImageFromCell(currentModalCell, fileName);
                renderCellModalGrid(currentModalCell).catch(err => console.warn('[STJ Editor] render error:', err));
                updateCellPreview(currentModalCell);
                autoSave({ immediate: true });
            }
        });
        ensureCellModalInnerTextPoleStyle(modal);
        ensureCellModalCommentHeaderEditor(modal);
        return modal;
    }

    function openCellModal(cell) {
        if (!cell) return;
        if (isDialogActive) return;
        closeLoraPanelIfOpen();
        if (currentModalCell === cell &&
            currentCellModal &&
            currentCellModal.classList.contains('visible')) {
            return;
        }

        if (!currentCellModal) currentCellModal = createCellModal();

        currentModalCell = cell;
        modalOriginalImages = [...getCellImages(cell)];
        modalOriginalKeyword = getCellKeyword(cell);
        _cellModalDraftSnapshot = null;
        document.body.classList.add('stj-cell-modal-editing');

        const isSpecial = cell.classList.contains('stj-special-item');
        const entryHostEl = currentCellModal.querySelector('#stj_cell_modal_entry_host');

        if (entryHostEl) {
            restoreMountedWorldEntry(entryHostEl);
            if (!isSpecial) {
                mountWorldEntryInCellModal(cell).catch(e => console.warn('[STJ Editor] entry mount error:', e));
            }
        }

        const grid = currentCellModal.querySelector('.stj-cell-modal-grid');
        grid.innerHTML = '';
        grid.scrollTop = 0;

        if (_cellVideoIO) {
            try { _cellVideoIO.disconnect(); } catch (e) { /* ignore */ }
            _cellVideoIO = null;
            _cellVideoIORoot = null;
        }

        const headerEl = currentCellModal.querySelector('.stj-cell-modal-header');
        let kwDisplayEl = currentCellModal.querySelector('#stj_cell_modal_keyword_display');
        if (!kwDisplayEl && headerEl) {
            kwDisplayEl = document.createElement('div');
            kwDisplayEl.className = 'stj-cell-modal-keyword-display';
            kwDisplayEl.id = 'stj_cell_modal_keyword_display';
            headerEl.appendChild(kwDisplayEl);
        } else if (kwDisplayEl && headerEl && kwDisplayEl.parentElement !== headerEl) {
            headerEl.appendChild(kwDisplayEl);
        }
        if (kwDisplayEl) {
            kwDisplayEl.textContent = isSpecial ? '' : (getCellKeyword(cell) || modalOriginalKeyword || '');
        }

        currentCellModal.classList.add('visible');
        document.body.classList.add('stj-cell-modal-active');

        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                if (!currentCellModal || currentModalCell !== cell) return;
                try {
                    renderCellModalGrid(cell).catch(e => console.warn('[STJ Editor] renderCellModalGrid error:', e));
                } catch (e) {
                    console.error('[STJ Editor] renderCellModalGrid error:', e);
                }
                if (!_cellModalDraftSnapshot) {
                    _cellModalDraftSnapshot = captureCellModalSnapshot(currentCellModal);
                }
            });
        });
        bindCellModalCommentEditor(currentCellModal, currentModalCell);
        setTimeout(() => {
            if (currentCellModal && currentModalCell === cell && !_cellModalDraftSnapshot) {
                _cellModalDraftSnapshot = captureCellModalSnapshot(currentCellModal);
            }
        }, 150);
        scheduleTreeHorizontalScrollbarUpdate(document.getElementById('stj_keywords_container'));
    }

    function closeCellModal(revert) {
        closeWildcardExternalWindow();
        undockAllWildcardModals();
        const cellWcHost = document.getElementById('stj_cell_wildcard_inline_host');
        if (cellWcHost) {
            cellWcHost.innerHTML = '';
            cellWcHost.style.display = 'none';
        }
        const loraBodyEl = document.getElementById('stj_lora_body');
        const crlModalEl = document.getElementById('crl-modal');
        if (crlModalEl && (!loraBodyEl || !loraBodyEl.classList.contains('stj-active-top-panel'))) {
            crlModalEl.style.setProperty('display', 'none', 'important');
            crlModalEl.classList.remove('visible');
        }
        
        if (!currentCellModal) return;
    
        try {
            if (revert) {
                revertCellModalChangesOnCancel(currentCellModal, currentModalCell);
            }
        } catch (e) {
            console.warn('[STJ Editor] closeCellModal revert error:', e);
        }
    
        try {
            const entryHostEl = currentCellModal.querySelector('#stj_cell_modal_entry_host');
            if (entryHostEl) {
                restoreMountedWorldEntry(entryHostEl);
            }
        } catch (e) {
            console.warn('[STJ Editor] restoreMountedWorldEntry error:', e);
        }
    
        const zoom = document.getElementById('stj_media_zoom');
        if (zoom) zoom.remove();
        document.body.classList.remove('stj-zoom-active');
    
        _cellModalDraftSnapshot = null;
        _cellModalSavedLexSnapshot = null;
        _cellModalHasPendingChanges = false;
        _cellModalIsApplying = false;
        currentCellModal.classList.remove('visible');
        currentModalCell = null;
        modalOriginalKeyword = '';
        modalOriginalImages = [];
        document.body.classList.remove('stj-cell-modal-active');
        document.body.classList.remove('stj-cell-modal-editing');
    
        if (_cellVideoIO) {
            try { _cellVideoIO.disconnect(); } catch (e) { /* ignore */ }
            _cellVideoIO = null;
            _cellVideoIORoot = null;
        }
        scheduleTreeHorizontalScrollbarUpdate(document.getElementById('stj_keywords_container'));
    }

    // stj_editor.js 内の applyCellModal 関数を以下のように完全に置き換える
    function applyCellModal() {
        if (!currentCellModal || !currentModalCell) return;
        const cell = currentModalCell;

        // ★ 決定時にテキストエリアの値をロアブックエントリに同期・保存させる
        const textarea = currentCellModal.querySelector('#stj_cell_modal_comment_wrap textarea[name="comment"]');
        if (textarea) {
            syncModalCommentToLorebookEntry(currentCellModal, cell, textarea.value);
        }
    
        let renameInfo = null;

        if (!cell.classList.contains('stj-special-item')) {
            const newKw = textarea ? textarea.value.trim() : '';
            const oldKw = String(modalOriginalKeyword || '').trim();

            if (oldKw && newKw && oldKw !== newKw) {
                renameInfo = {
                    cell,
                    oldKw,
                    newKw,
                    uid: getCellUid(cell),
                    worldName: getCharacterWorldInfoName(),
                };
            }

            if (oldKw && newKw && oldKw !== newKw) {
                try {
                    const ctx = window.SillyTavern?.getContext?.();
                    const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
                    const ext = char?.data?.extensions?.image_display_extension;

                    if (renameInfo && ext && typeof ext === 'object') {
                        renameInfo.hadImage = Object.prototype.hasOwnProperty.call(ext, oldKw);
                    }

                    if (ext && typeof ext === 'object' && !ext[newKw] &&
                        Object.prototype.hasOwnProperty.call(ext, oldKw)) {
                        ext[newKw] = ext[oldKw];
                        delete ext[oldKw];

                        window.__stjRecentImageRenames =
                            window.__stjRecentImageRenames || new Map();
                        window.__stjRecentImageRenames.set(String(newKw), Date.now());
                        window.ImageDisplayTombstones?.unmarkDeleted?.(char?.name, [oldKw, newKw]);

                        window.CharStore?.saveCharacterExtension?.(
                            'image_display_extension', ext, { immediate: true, replace: true }
                        );
                        window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                            detail: { charName: char?.name, imageMap: ext }
                        }));
                    }
                } catch (e) {
                    console.warn('[STJ Editor] セル名変更の画像移行エラー:', e);
                }
            }

            if (newKw) {
                const dup = findDuplicateKeyword(cell, newKw);
                if (dup) {
                    showKeywordDuplicateWarning(newKw);
                    if (textarea) {
                        textarea.style.borderColor = '#e53e3e';
                        textarea.style.boxShadow = '0 0 0 2px rgba(229, 62, 62, 0.4)';
                        textarea.title = '既に同じキーワードが設定されています';
                        try { textarea.focus(); } catch (e) { /* ignore */ }
                    }
                    return; // 重複時は保存せずにモーダルを閉じない
                }
            }
        }
        
        // 変更がない場合は暗転させない
        const oldKwForCheck = String(modalOriginalKeyword || '').trim();
        const newKwForCheck = textarea ? textarea.value.trim() : oldKwForCheck;
        const normalizeImages = (arr) => (Array.isArray(arr) ? arr : [])
            .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
            .map((v) => String(v))
            .join('\u0000');

        const currentImages = getCellImages(cell);
        const imagesChanged =
            normalizeImages(currentImages) !== normalizeImages(modalOriginalImages);
        const nameChanged = newKwForCheck !== oldKwForCheck;

        const shouldLock = nameChanged || imagesChanged;

        window.__stjShouldLockOnApply = shouldLock;
        if (shouldLock) {
            showStjProcessLockOverlay('エントリ情報を反映中…');

            // 万一待機処理が固まっても暗転を残さない
            clearTimeout(window.__stjOverlayWatchdog);
            window.__stjOverlayWatchdog = setTimeout(() => {
                hideStjProcessLockOverlay();
                window.__stjShouldLockOnApply = false;
            }, 8000);
        }

        // 問題なければ正式に適用してモーダルを閉じる
        window.__stjPendingCellRename = renameInfo;
        doApplyCellModal();
    }

    async function waitForCellRenameIntegration(info) {
        if (!info) return;

        const { cell, oldKw, newKw, uid, worldName } = info;
        const deadline = Date.now() + 8000;
        let stableTicks = 0;

        const hasMeaningfulLex = (data) => Boolean(
            data &&
            (data.img_prompt ||
             data.negative_prompt ||
             (Array.isArray(data.choices) && data.choices.length > 0) ||
             (Array.isArray(data.variables) && data.variables.length > 0))
        );

        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 120));

            let ok = true;

            // JSONツリー上のセル名が新名へ切り替わっている
            if (cell && cell.isConnected) {
                const cellKw = String(getCellKeyword(cell) || '').trim();
                if (cellKw !== newKw) ok = false;
            }

            // 画像マッピングが新名へ移行し、旧名が残っていない
            try {
                const ctx = window.SillyTavern?.getContext?.();
                const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
                const ext = char?.data?.extensions?.image_display_extension;
                if (ext && typeof ext === 'object') {
                    if (Object.prototype.hasOwnProperty.call(ext, oldKw)) ok = false;
                    if (Object.prototype.hasOwnProperty.call(ext, newKw) === false) {
                        // 旧名に画像がなかった場合は新名も不要
                        const hadOld = info.hadImage === true;
                        if (hadOld) ok = false;
                    }
                }
            } catch (e) { /* ignore */ }

            // 選択肢・プロンプトなどLEXデータが新名側へ移っている
            try {
                if (uid && worldName && window.LorebookExpansion?.getDataFor) {
                    const oldData = window.LorebookExpansion.getDataFor(
                        worldName, uid, { comment: oldKw, keys: [oldKw] }
                    );
                    const newData = window.LorebookExpansion.getDataFor(
                        worldName, uid, { comment: newKw, keys: [newKw] }
                    );
                    if (hasMeaningfulLex(oldData) && !hasMeaningfulLex(newData)) {
                        ok = false;
                    }
                }
            } catch (e) { /* ignore */ }

            if (ok) {
                stableTicks += 1;
                if (stableTicks >= 5) break;
            } else {
                stableTicks = 0;
            }
        }
    }

    async function doApplyCellModal() {
        if (!currentCellModal || !currentModalCell) return;
        _cellModalIsApplying = true;
        _stjLorebookSyncGeneration++;
        try {
            const cell = currentModalCell;
            const entryHostEl = currentCellModal.querySelector('#stj_cell_modal_entry_host');
            const sourceEntryEl = entryHostEl?._sourceEntryEl || entryHostEl?._movedEntryEl || null;

            updateCellPreview(cell);
            runLiveTest();
            autoSave({ immediate: true });
            try {
                if (window.LorebookExpansion?.cleanupLexDuplicateKeys) {
                    window.LorebookExpansion.cleanupLexDuplicateKeys();
                }
                if (typeof window.saveSettingsDebounced === 'function') {
                    window.saveSettingsDebounced();
                }
            } catch (e) { /* ignore */ }

            if (entryHostEl) {
                restoreMountedWorldEntry(entryHostEl);
            }
            if (sourceEntryEl) {
                await flushWorldInfoPersist(sourceEntryEl);
            }

            const zoom = document.getElementById('stj_media_zoom');
            if (zoom) zoom.remove();
            document.body.classList.remove('stj-zoom-active');

            _cellModalDraftSnapshot = null;
            currentCellModal.classList.remove('visible');
            currentModalCell = null;
            modalOriginalKeyword = '';
            modalOriginalImages = [];
            document.body.classList.remove('stj-cell-modal-active');
            document.body.classList.remove('stj-cell-modal-editing');

            if (_cellVideoIO) {
                try { _cellVideoIO.disconnect(); } catch (e) { /* ignore */ }
                _cellVideoIO = null;
                _cellVideoIORoot = null;
            }
            
        } finally {
            try {
                if (window.__stjPendingCellRename) {
                    await waitForCellRenameIntegration(window.__stjPendingCellRename);
                }
                await _stjApplyTreeLayout();
            } catch (e) {
                console.warn('[STJ Editor] モーダル適用後レイアウトエラー:', e);
            } finally {
                _stjLorebookSyncGeneration++;
                _cellModalIsApplying = false;
                scheduleTreeHorizontalScrollbarUpdate(document.getElementById('stj_keywords_container'));
                window.__stjPendingCellRename = null;
                if (window.__stjShouldLockOnApply) {
                    clearTimeout(window.__stjOverlayWatchdog);
                    hideStjProcessLockOverlay();
                    window.__stjShouldLockOnApply = false;
                }
            }
        }
    }

    let _cellVideoIO = null;
    let _cellVideoIORoot = null;

    function ensureCellVideoIO(grid) {
        if (_cellVideoIO && _cellVideoIORoot === grid) return _cellVideoIO;
        if (_cellVideoIO) {
            try { _cellVideoIO.disconnect(); } catch (e) { /* ignore */ }
        }
        _cellVideoIORoot = grid;
        _cellVideoIO = new IntersectionObserver(() => { /* no-op */ }, {
            threshold: 0.1,
            root: grid,
        });
        return _cellVideoIO;
    }

    function resolveModalMediaPath(fileName, charName) {
        if (!fileName || typeof fileName !== 'string') return '';
        if (/^https?:\/\//i.test(fileName)) return fileName;
        if (fileName.startsWith('/')) return fileName;
        if (fileName.startsWith('user/images/')) return '/' + fileName;
        if (!charName) return '/' + fileName;
        return '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(fileName);
    }

    async function renderCellModalGrid(cell) {
        if (!currentCellModal || !cell) return;

        const myToken = ++_currentGridRenderToken;

        const rawImages = getCellImages(cell);
        const images = rawImages.map(f => resolveThumbToOriginal(f));

        const grid = currentCellModal.querySelector('.stj-cell-modal-grid');
        if (!grid) return;

        const neededSlots = Math.max(8, Math.ceil(images.length / 4) * 4);
        const currentCount = grid.children.length;
        for (let i = currentCount; i < neededSlots; i++) {
            const slot = document.createElement('div');
            slot.className = 'stj-cell-modal-slot';
            slot.dataset.index = String(i);
            slot.innerHTML = `<button type="button" class="stj-cell-modal-slot-remove" title="${_t('stj.cell_modal.slot_remove_title', '登録解除')}">×</button>`;
            grid.appendChild(slot);
        }

        const slots = grid.querySelectorAll('.stj-cell-modal-slot');
        const charName = document.getElementById('stj_char_name_display')?.textContent || '';
        const io = ensureCellVideoIO(grid);

        const thumbPromises = new Map();
        for (let i = 0; i < images.length; i++) {
            const fileName = images[i];
            if (!fileName || !isVideoUrl(fileName)) continue;
            thumbPromises.set(i, ensureThumbForEditor(fileName, charName));
        }

        for (let i = 0; i < slots.length; i++) {
            if (myToken !== _currentGridRenderToken) return;

            const slot = slots[i];
            const fileName = images[i];
            const rawFileName = rawImages[i];

            if (!fileName) {
                slot.querySelectorAll(':scope > img, :scope > video').forEach(el => {
                    if (el.tagName === 'VIDEO') {
                        try { el.pause(); } catch (e) { /* ignore */ }
                    }
                    el.remove();
                });
                attachVideoBadge(slot, false).catch(() => {});
                try { io.unobserve(slot); } catch (e) { /* ignore */ }
                slot.removeAttribute('data-file-name');
                delete slot.dataset.fileName;
                continue;
            }

            const fullPath = resolveModalMediaPath(fileName, charName);
            const isVideo = isVideoUrl(fileName);

            slot.dataset.fileName = rawFileName || fileName;

            const existing = slot.querySelector(':scope > img, :scope > video');
            if (existing) {
                const existingSrc = existing.getAttribute('data-src') || existing.getAttribute('src');
                const existingIsVideo = existing.tagName === 'VIDEO';
                if (existingIsVideo === isVideo && existingSrc === fullPath) {
                    attachVideoBadge(slot, isVideo, fileName, charName).catch(() => {});
                    continue;
                }
                if (existingIsVideo) {
                    try { existing.pause(); } catch (e) { /* ignore */ }
                    try { io.unobserve(slot); } catch (e) { /* ignore */ }
                }
                existing.remove();
            }

            const openZoom = (e) => {
                e.stopPropagation();
                e.preventDefault();
                showMediaZoom(fullPath, isVideo);
            };

            if (isVideo) {
                const thumbUrl = await thumbPromises.get(i);
                if (myToken !== _currentGridRenderToken) return;
                if (thumbUrl) {
                    const img = document.createElement('img');
                    img.src = thumbUrl;
                    img.dataset.src = thumbUrl;
                    img.dataset.videoSrc = fullPath;
                    img.alt = fileName;
                    img.className = 'gic-cell-thumb';
                    img.style.cssText =
                        'width:100%;height:100%;object-fit:contain;display:block;' +
                        'pointer-events:auto;cursor:zoom-in;background:#000;';
                    img.addEventListener('click', openZoom);
                    slot.insertBefore(img, slot.firstChild);
                    attachVideoBadge(slot, true, fileName, charName).catch(() => {});
                    continue;
                }

                const v = document.createElement('video');
                v.className = 'gic-cell-video';
                v.dataset.src = fullPath;
                v.setAttribute('muted', '');
                v.setAttribute('loop', '');
                v.setAttribute('playsinline', '');
                v.setAttribute('webkit-playsinline', '');
                v.setAttribute('preload', 'auto');
                v.muted = true;
                v.loop = true;
                v.playsInline = true;
                v.preload = 'auto';
                v.style.cssText =
                    'width:100%;height:100%;object-fit:contain;display:block;' +
                    'background:#000;pointer-events:auto;cursor:zoom-in;';
                v.addEventListener('click', openZoom);
                v.addEventListener('loadeddata', () => {
                    try {
                        if (Number.isFinite(v.duration) && v.duration > 0.1) {
                            v.currentTime = Math.min(1, v.duration * 0.1);
                        }
                    } catch (e) { /* ignore */ }
                }, { once: true });
                v.src = fullPath;
                slot.insertBefore(v, slot.firstChild);
                io.observe(slot);
                attachVideoBadge(slot, true, fileName, charName).catch(() => {});
            } else {
                let displaySrc = fullPath;
                if (/\.(gif|png)$/i.test(fileName)) {
                    try {
                        if (window.GicApi?.getStaticFrameUrl) {
                            const staticUrl = await window.GicApi.getStaticFrameUrl(fileName, charName);
                            if (myToken !== _currentGridRenderToken) return;
                            if (staticUrl) displaySrc = staticUrl;
                        }
                    } catch (e) { /* ignore */ }
                }

                const img = document.createElement('img');
                img.src = displaySrc;
                img.dataset.src = fullPath;
                img.alt = fileName;
                img.style.cssText =
                    'width:100%;height:100%;object-fit:contain;display:block;' +
                    'pointer-events:auto;cursor:zoom-in;';
                img.addEventListener('click', openZoom);
                slot.insertBefore(img, slot.firstChild);

                attachVideoBadge(slot, false, fileName, charName).catch(() => {});
            }
        }
    }

    function showMediaZoom(src, isVideo) {
        const existing = document.getElementById('stj_media_zoom');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'stj_media_zoom';
        overlay.className = 'stj-media-zoom';

        let mediaEl;
        if (isVideo) {
            mediaEl = document.createElement('video');
            mediaEl.dataset.src = src;
            mediaEl.setAttribute('controls', '');
            mediaEl.setAttribute('playsinline', '');
            mediaEl.setAttribute('webkit-playsinline', '');
            mediaEl.setAttribute('autoplay', '');
            mediaEl.setAttribute('loop', '');
            mediaEl.controls = true;
            mediaEl.loop = true;
            mediaEl.playsInline = true;
            mediaEl.autoplay = true;
            mediaEl.muted = false;
            mediaEl.preload = 'auto';
            mediaEl.src = src;
        } else {
            mediaEl = document.createElement('img');
            mediaEl.src = src;
            mediaEl.alt = '';
            mediaEl.dataset.src = src;
        }
        mediaEl.className = 'stj-media-zoom-content';
        overlay.appendChild(mediaEl);

        const close = () => {
            overlay.remove();
            document.body.classList.remove('stj-zoom-active');
            document.removeEventListener('keydown', onKeyDown);
            try { mediaEl.pause && mediaEl.pause(); } catch (e) { /* ignore */ }
        };
        const onKeyDown = (e) => {
            if (e.key === 'Escape') close();
        };

        overlay.addEventListener('click', (e) => {
            if (e.target === mediaEl) {
                if (isVideo) return;
                e.stopPropagation();
                e.preventDefault();
                close();
                return;
            }
            e.stopPropagation();
            e.preventDefault();
            close();
        });

        document.addEventListener('keydown', onKeyDown);
        document.body.classList.add('stj-zoom-active');
        document.body.appendChild(overlay);

        if (isVideo) {
            mediaEl.play().catch((err) => {
                console.warn('[STJ Video Zoom] autoplay failed, retrying muted:', err);
                mediaEl.muted = true;
                mediaEl.play().catch(() => {});
            });
        }
    }

    function updateCellPreview(cell) {
        if (!cell) return;
    
        const previewEl = cell.querySelector('.stj-image-preview');
    
        if (!previewEl) return;
    
        const charName =
            document
                .getElementById('stj_char_name_display')
                ?.textContent
                ?.trim() ||
            detectCharacterNameFromDOM();
    
        const images = getCellImages(cell);
    
        updateImagePreview(
            previewEl,
            charName,
            images.join(','),
            0
        );
    }
    
    function refreshAllCellPreviews(delay = 150) {
        setTimeout(() => {
            const charName =
                document
                    .getElementById('stj_char_name_display')
                    ?.textContent
                    ?.trim() ||
                detectCharacterNameFromDOM();
    
            if (!charName) {
                console.warn(
                    '[STJ Editor] refreshAllCellPreviews skipped: charName is empty'
                );
                return;
            }
    
            const nameEl = document.getElementById('stj_char_name_display');
    
            if (nameEl && !nameEl.textContent?.trim()) {
                nameEl.textContent = charName;
            }
    
            const scope =
                document.getElementById('stj_export_modal') ||
                document;
    
            scope
                .querySelectorAll(
                    '.stj-keyword-item, .stj-special-item'
                )
                .forEach((cell) => {
                    if (!cell.isConnected) return;
    
                    const images = getCellImages(cell);
    
                    if (!images.length) return;
    
                    updateCellPreview(cell);
                });
        }, delay);
    }

    let stjFirstOpenRecoveryRunning = false;
    
    async function recoverFirstOpenThumbnails() {
        if (stjFirstOpenRecoveryRunning) return;
    
        stjFirstOpenRecoveryRunning = true;
    
        try {
            let charName = '';
    
            for (let attempt = 0; attempt < 25; attempt++) {
                charName =
                    document
                        .getElementById('stj_char_name_display')
                        ?.textContent
                        ?.trim() ||
                    detectCharacterNameFromDOM();
    
                if (charName) {
                    break;
                }
    
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
    
            if (!charName) {
                console.warn(
                    '[STJ Editor] 初回サムネイル復旧を中止: charName を解決できません'
                );
                return;
            }
    
            const nameEl = document.getElementById('stj_char_name_display');
    
            if (nameEl && !nameEl.textContent?.trim()) {
                nameEl.textContent = charName;
            }
    
            try {
                await syncEditorWithLatestLorebook(charName);
            } catch (error) {
                console.warn(
                    '[STJ Editor] 初回サムネイル復旧の同期エラー:',
                    error
                );
            }
    
            
    
            setTimeout(() => refreshAllCellPreviews(300), 300);
            setTimeout(() => refreshAllCellPreviews(1000), 1000);
            setTimeout(() => refreshAllCellPreviews(2500), 2500);
        } finally {
            setTimeout(() => {
                stjFirstOpenRecoveryRunning = false;
            }, 3000);
        }
    }
    
    function installStjExportModalPreviewRefresher() {
        if (window.stjExportModalPreviewRefresherInstalled) {
            return;
        }
    
        const modal = document.getElementById('stj_export_modal');
    
        if (!modal) {
            setTimeout(installStjExportModalPreviewRefresher, 500);
            return;
        }
    
        window.stjExportModalPreviewRefresherInstalled = true;
    
        let lastVisible = false;
    
        const checkVisibility = () => {
            const isVisible =
                window.getComputedStyle(modal).display !== 'none';
    
            if (isVisible && !lastVisible) {
                console.log(
                    '[STJ Editor] stj_export_modal 表示を検出: 初回サムネイル復旧を開始します'
                );
    
                recoverFirstOpenThumbnails();
            }
    
            lastVisible = isVisible;
        };
    
        const observer = new MutationObserver(checkVisibility);
    
        observer.observe(modal, {
            attributes: true,
            attributeFilter: ['style', 'class']
        });
    
        checkVisibility();
    }
    
    installStjExportModalPreviewRefresher();
    
    window.addEventListener(
        'stj-cell-menu-branch-confirmed',
        () => {
            refreshAllCellPreviews(500);
        }
    );
    
    function handleCellDropFromPath(cell, path) {
        cell = resolveDropTargetCell(cell);
        if (!cell || !path) return;
        cell.classList.remove('stj-drop-target');
        const rawName = extractFileNameFromPath(path);
        if (!rawName) {
            console.log(`[STJ Editor] 無効なファイル名のためスキップ: ${String(path).slice(0, 80)}`);
            return;
        }

        const fileName = resolveThumbToOriginal(rawName);

        if (!/\.(png|jpe?g|gif|webp|avif|bmp|mp4|webm)$/i.test(fileName)) {
            console.log(`[STJ Editor] 拡張子なしのためスキップ: ${fileName}`);
            return;
        }

        const added = addImageToCell(cell, fileName);
        if (!added) {
            console.log(`[STJ Editor] ${fileName} は追加できません（重複）`);
            return;
        }
        updateCellPreview(cell);

        if (currentModalCell === cell && currentCellModal && currentCellModal.classList.contains('visible')) {
            renderCellModalGrid(cell).catch(e => console.warn('[STJ Editor] render error:', e));
        }

        try { runLiveTest(); } catch (_) {}
        autoSave({ immediate: true });
        _stjScheduleTreeLayout();
        console.log(`[STJ Editor] 🖼️ ドロップで追加: ${fileName}`);
    }

    function handleCellDrop(cell, e) {
        if (!cell) return;
        cell.classList.remove('stj-drop-target');
        let path = '';
        try {
            path = e.dataTransfer.getData('application/x-gic-path')
                || e.dataTransfer.getData('text/plain')
                || e.dataTransfer.getData('text/uri-list')
                || '';
        } catch (_) {}
        handleCellDropFromPath(cell, path);
    }

    function setupCellDropTargets(container) {
        if (!container) container = document;
        const cells = container.querySelectorAll('.stj-keyword-item, .stj-special-item');
        cells.forEach(cell => {
            if (cell.dataset.gicDropReady === '1') return;
            cell.dataset.gicDropReady = '1';
            cell.addEventListener('dragenter', (e) => {
                if (!window.__gicDragInProgress) return;
                e.preventDefault();
                e.stopPropagation();
                cell.classList.add('stj-drop-target');
            });
            cell.addEventListener('dragover', (e) => {
                if (!window.__gicDragInProgress) return;
                e.preventDefault();
                e.stopPropagation();
                cell.classList.add('stj-drop-target');
            });
            cell.addEventListener('dragleave', (e) => {
                if (!window.__gicDragInProgress) return;
                if (e.relatedTarget && cell.contains(e.relatedTarget)) return;
                cell.classList.remove('stj-drop-target');
            });
        });
    }

    function installGlobalDropInterceptor() {
        if (window.__gicDropInterceptorInstalled) return;
        window.__gicDropInterceptorInstalled = true;

        window.addEventListener('dragover', (e) => {
            if (!window.__gicDragInProgress) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            const cell = e.target && e.target.closest
                ? e.target.closest('.stj-keyword-item, .stj-special-item')
                : null;
            if (cell) {
                try { e.dataTransfer.dropEffect = 'copy'; } catch (_) {}
                cell.classList.add('stj-drop-target');
            }
        }, true);

        window.addEventListener('dragenter', (e) => {
            if (!window.__gicDragInProgress) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        }, true);

        window.addEventListener('drop', (e) => {
            if (!window.__gicDragInProgress) return;
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            const cell = e.target && e.target.closest
                ? e.target.closest('.stj-keyword-item, .stj-special-item')
                : null;
            if (!cell) return;
            handleCellDrop(cell, e);
        }, true);

        window.addEventListener('dragleave', (e) => {
            if (!window.__gicDragInProgress) return;
            const cell = e.target && e.target.closest
                ? e.target.closest('.stj-keyword-item, .stj-special-item')
                : null;
            if (!cell) return;
            if (e.relatedTarget && cell.contains(e.relatedTarget)) return;
            cell.classList.remove('stj-drop-target');
        }, true);

        console.log('[STJ Editor] 🌐 グローバル drop インターセプタを設置しました');
    }

    function installCustomDropListener() {
        if (window.__gicCustomDropListenerInstalled) return;
        window.__gicCustomDropListenerInstalled = true;

        window.addEventListener('gic-drop-file', (e) => {
            const { path, paths, cell, x, y } = e.detail || {};
            const pathList = (Array.isArray(paths) && paths.length > 0)
                ? paths
                : (path ? [path] : []);
            if (pathList.length === 0) return;

            if (cell) {
                for (const p of pathList) {
                    handleCellDropFromPath(cell, p);
                }
                return;
            }

            if (currentModalCell && currentCellModal && currentCellModal.classList.contains('visible')) {
                const contentEl = currentCellModal.querySelector('.stj-cell-modal-content');
                if (contentEl && typeof x === 'number' && typeof y === 'number') {
                    const rect = contentEl.getBoundingClientRect();
                    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                        for (const p of pathList) {
                            handleCellDropFromPath(currentModalCell, p);
                        }
                    }
                }
            }
        });

        console.log('[STJ Editor] 🎯 カスタムドロップリスナーを設置しました');
    }

    function attachKeywordRowListeners(item, index) {
        item.addEventListener('click', (e) => {
            if (e.target.closest('button')) return;
            if (isDialogActive) return;
            openCellModal(item);
        });
    }

    function runLiveTest() {
        const testInput = document.getElementById('stj_test_input');
        const testResult = document.getElementById('stj_test_result');
        if (!testInput || !testResult) return;

        const text = testInput.value.trim();
        const items = document.querySelectorAll('#stj_keywords_container .stj-keyword-item');
        items.forEach(item => {
            item.style.border = '';
            item.style.backgroundColor = '';
        });

        if (!text) {
            testResult.innerHTML = `${_t('stj.test.result_prefix', '判定結果')}: ` +
                `<span style="color: #aaa; font-weight: normal;">${_t('stj.test.empty_hint', '文章を入力するとヒットするキーワードが表示されます')}</span>`;
            return;
        }

        const candidates = [];
        items.forEach(item => {
            const kw = getCellKeyword(item);
            if (!kw) return;
            const images = getCellImages(item);
            candidates.push({
                element: item,
                keyword: kw,
                imageName: images[0] || '',
                complexity: calcConditionComplexity(kw)
            });
        });
        candidates.sort((a, b) => b.complexity - a.complexity);

        let matched = null;
        for (const c of candidates) {
            try {
                if (evaluateCondition(c.keyword, text)) { matched = c; break; }
            } catch (e) { /* ignore */ }
        }

        const prefix = _t('stj.test.result_prefix', '判定結果');

        if (matched) {
            const fileDisp = matched.imageName || _t('stj.test.file_unspecified', '未指定');
            testResult.innerHTML = `${prefix}: ` +
                `<span style="color: #64b5f6; font-size: 16px;">${_t('stj.test.matched', `「${matched.keyword}」 にマッチしました！ (ファイル: ${fileDisp})`, { keyword: matched.keyword, file: fileDisp })}</span>`;
            matched.element.style.border = '2px solid #64b5f6';
            matched.element.style.backgroundColor = 'rgba(100, 181, 246, 0.15)';
        } else {
            const defaultCell = document.querySelector('.stj-special-item:nth-child(1)');
            const defaultImages = defaultCell ? getCellImages(defaultCell) : [];
            const defDisplay = defaultImages[0] || 'defa';
            testResult.innerHTML = `${prefix}: ` +
                `<span style="color: #ffb74d;">${_t('stj.test.no_match', `一致するキーワードがありません（デフォルト「${defDisplay}」が適用されます）`, { default: defDisplay })}</span>`;
        }
    }

    function addKeywordRow(modal) {
        const container = modal.querySelector('#stj_keywords_container');
        const itemCount = container.querySelectorAll('.stj-keyword-item').length;
        const newItem = document.createElement('div');
        newItem.className = 'stj-keyword-item';
        newItem.setAttribute('data-image-list', '[]');
        newItem.setAttribute('data-keyword', '');
        
        // ★ 追加: 新規作成時はキーワードが空なので即座に非表示
        newItem.style.setProperty('display', 'none', 'important');
        
        newItem.innerHTML = `
            <div class="stj-image-preview" id="stj_preview_${itemCount}" style="position: collapse;">
                <div class="stj-preview-text">${_t('stj.preview.placeholder', 'プレビュー')}</div>
            </div>
            <div class="stj-keyword-display"></div>
        `;
        container.appendChild(newItem);
        attachKeywordRowListeners(newItem, itemCount);
        setupCellDropTargets(newItem);
        modal.scrollTop = modal.scrollHeight;
        runLiveTest();
        autoSave({ immediate: true });
        _stjScheduleTreeLayout();
    }

    function buildImageMapFromLegacySavedData(data, charName) {
        const imageMap = {};
        const toPaths = (names) => (names || []).map(name => {
            const cleaned = extractFileNameFromPath(name);
            const resolved = resolveThumbToOriginal(cleaned);
            return `user/images/${charName}/${resolved}`;
        });

        if (Array.isArray(data.defaultImages) && data.defaultImages.length > 0) {
            const paths = toPaths(data.defaultImages);
            imageMap.default = paths.length === 1 ? paths[0] : paths;
        }
        if (Array.isArray(data.thumbnailImages) && data.thumbnailImages.length > 0) {
            const paths = toPaths(data.thumbnailImages);
            imageMap.thumbnail = paths.length === 1 ? paths[0] : paths;
        }
        if (Array.isArray(data.keywords)) {
            data.keywords.forEach(kw => {
                if (!kw.keyword) return;
                const paths = toPaths(kw.images || []);
                imageMap[kw.keyword] = paths.length === 0
                    ? []
                    : (paths.length === 1 ? paths[0] : paths);
            });
        }
        return imageMap;
    }

    // stj_editor.js 内の loadExistingJSONData 関数を以下のように置き換え
    async function loadExistingJSONData(charName) {
        if (!charName) { console.warn('[STJ Editor] charName 空'); return false; }
        let imageMap = null;
        let hasCharData = false;
        try {
            const context = getSTContext();
            const charFromList = context?.characters?.[context?.characterId];
            let ext = charFromList?.data?.extensions?.image_display_extension;
            if (ext === undefined) {
                ext = context?.character?.data?.extensions?.image_display_extension;
            }
            if (ext !== undefined && typeof ext === 'object') {
                hasCharData = true;
                
                // ★ 有効なキーワード集合を構築
                const validKeywords = new Set(['default', 'thumbnail']);
                let entriesLoaded = false;
                try {
                    const worldName = getCharacterWorldInfoName();
                    if (worldName) {
                        const entries = await loadWorldInfoEntries(worldName);
                        if (entries && typeof entries === 'object' && Object.keys(entries).length > 0) {
                            entriesLoaded = true;
                            const list = Array.isArray(entries) ? entries : Object.values(entries);
                            for (const entry of list) {
                                const kw = getEntryKeyword(entry);
                                if (kw) validKeywords.add(String(kw).trim());
                                const keys = getEntryKeys(entry);
                                keys.forEach(k => {
                                    const t = String(k).trim();
                                    if (t) validKeywords.add(t);
                                });
                            }
                        }
                    }
                } catch (e) { /* ignore */ }
                
                const filteredExt = {};
                const deletedKeys = new Set();
                let nullRemoved = 0;
                let orphanRemoved = 0;
                for (const [k, v] of Object.entries(ext)) {
                    if (v === null || v === undefined) {
                        nullRemoved++;
                        deletedKeys.add(k);
                        continue;
                    }
                    // ★ 実際のロアブックエントリに存在するキーワードのみ許可
                    if (k !== 'default' && k !== 'thumbnail' && entriesLoaded && !isValidKeywordKey(k, validKeywords)) {
                        console.log(`[STJ Editor] 🧹 loadExistingJSONData: 無効な残骸キー "${k}" を除外`);
                        if (typeof _explicitlyDeletedKeys !== 'undefined' && _explicitlyDeletedKeys) {
                            _explicitlyDeletedKeys.add(k);
                        }
                        deletedKeys.add(k);
                        orphanRemoved++;
                        continue;
                    }
                    filteredExt[k] = v;
                }
                
                if (deletedKeys.size > 0) {
                    window.ImageDisplayTombstones?.markDeleted?.(charName, Array.from(deletedKeys));
                }
                if (nullRemoved > 0 || orphanRemoved > 0) {
                    try {
                        const context = getSTContext();
                        const charFromList = context?.characters?.[context?.characterId];
                        if (charFromList?.name === charName && charFromList?.data?.extensions) {
                            charFromList.data.extensions.image_display_extension = filteredExt;
                        }
                        if (context?.character?.name === charName && context?.character?.data?.extensions) {
                            context.character.data.extensions.image_display_extension = filteredExt;
                        }
                        window.CharStore?.saveCharacterExtension?.(
                            'image_display_extension', filteredExt, {
                                immediate: true,
                                replace: true,
                                unsetKeys: Array.from(deletedKeys),
                            }
                        );
                        if (typeof window.saveCharacterDebounced === 'function') {
                            window.saveCharacterDebounced();
                        }
                    } catch (e) {
                        console.warn('[STJ Editor] クリーンアップ失敗:', e);
                    }
                }
                if (Object.keys(filteredExt).length > 0) {
                    imageMap = filteredExt;
                }
            }
        } catch (e) { /* ignore */ }
        
        if (!imageMap && !hasCharData) {
            try {
                window.CharStore?.saveCharacterExtension?.(
                    'image_display_extension', {}, { immediate: true, replace: true }
                );
                console.log(`[STJ Editor] 🚫 _ext.json フォールバック無効化: 空データを保存して復活を防止`);
            } catch (e) { /* ignore */ }
        }
    
        if (imageMap) {
            const existingMap = imageMap;
            populateFormFromImageMap(existingMap);
            try { saveData({ silent: true }); } catch (e) { /* ignore */ }
        }
        return hasCharData;
    }

    const STJ_TREE_CELL_W = 160;
    const STJ_TREE_CELL_H = 160;
    const STJ_TREE_H_GAP = 100;
    const STJ_TREE_V_GAP = 30;
    const STJ_TREE_PADDING = 40;
    const STJ_REVERSE_DOT_RADIUS = 6;
    const STJ_REVERSE_DOT_INSET = 12;
    const STJ_REVERSE_DOT_SPACING = 20;
    const STJ_REVERSE_CONNECTION_COLORS = [
        '#ef4444', '#ff9f43', '#facc15', '#22c55e', '#3b82f6', '#a855f7', '#ec4899',
    ];

    function _stjToHalfWidth(str) {
        return String(str).replace(/[Ａ-Ｚａ-ｚ０-９]/g, c =>
            String.fromCharCode(c.charCodeAt(0) - 0xFEE0)
        );
    }

    function _stjToFullWidth(str) {
        return String(str).replace(/[A-Za-z0-9]/g, c =>
            String.fromCharCode(c.charCodeAt(0) + 0xFEE0)
        );
    }

    function _stjInstallPanningHandlers() {
        if (window.__stjPanningHandlersInstalled) return;
        window.__stjPanningHandlersInstalled = true;

        const container = document.getElementById('stj_keywords_container');
        if (!container) {
            setTimeout(_stjInstallPanningHandlers, 500);
            return;
        }

        // パンニング用のイベントリスナー
        container.addEventListener('mousedown', _stjStartPanning, { passive: false });
        document.addEventListener('mousemove', _stjPan, { passive: false });
        document.addEventListener('mouseup', _stjEndPanning);
        document.addEventListener('mouseleave', _stjEndPanning);

        // カーソルを変更してドラッグ可能であることを示す
        container.style.cursor = 'grab';
    }
    
    function _stjExtractChoiceNumber(text) {
        if (!text || typeof text !== 'string') return null;
        const normalized = _stjToHalfWidth(text);
        if (window.LorebookExpansion?.extractChoiceNumber) {
            return window.LorebookExpansion.extractChoiceNumber(normalized);
        }
        const pats = [
            // 選択肢○○○形式（全角/半角数字に対応）
            /\u9078\u629e\u80a2[\u300c\u300e\"']?([\d\uFF10-\uFF19]{1,4})[\u300d\u300f\"']?/,
            /choice[^\\d\uFF10-\uFF19]{0,3}([\d\uFF10-\uFF19]{1,4})/i,
            // 単体の数字（全角/半角）
            /(?:^|\\s)([\d\uFF10-\uFF19]{3,4})(?:\\s|$|[\u3000\u3002.,])/,
            /([\d\uFF10-\uFF19]{3})/,
        ];
        for (const pat of pats) {
            const m = normalized.match(pat);
            if (m) return String(m[1]).padStart(3, '0');
        }
        return null;
    }

    function _stjFindEntryByChoice(entries, choiceNum) {
        if (window.LorebookExpansion?.findEntryByChoice) {
            return window.LorebookExpansion.findEntryByChoice(entries, choiceNum);
        }
        if (!entries || !choiceNum) return null;
        const list = Array.isArray(entries) ? entries : Object.values(entries);
        // ★ 文字列を半角に正規化して比較
        const normalizedChoiceNum = _stjToHalfWidth(String(choiceNum).trim());
        for (const entry of list) {
            if (!entry) continue;
            for (const key of getEntryKeys(entry)) {
                const k = String(key).trim();
                const normalizedK = _stjToHalfWidth(k);
                if (normalizedK === normalizedChoiceNum) return entry;
            }
        }
        return null;
    }

    function _stjFindEntryByKeywordLoose(list, choiceStr) {
        if (!Array.isArray(list) || !choiceStr) return null;
        const raw = String(choiceStr).trim();
        if (!raw) return null;

        const num = _stjExtractChoiceNumber(raw);
        if (num) {
            const normalizedNum = _stjToHalfWidth(num);
            for (const e of list) {
                const kw = getEntryKeyword(e);
                if (!kw) continue;
                const normalizedKw = _stjToHalfWidth(kw);
                if (normalizedKw === normalizedNum) return e;
            }
        }

        const clean = raw.replace(/^\u9078\u629e\u80a2[\u300c\u300e\"']?/, '')
                         .replace(/[\u300d\u300f\"']$/, '')
                         .replace(/^choice[:\\s]*/i, '')
                         .replace(/^[\uff10-\uff19\\d]{1,4}[:\\uff1a\\s]*/, '')
                         .trim();
        if (!clean) return null;

        // ★ 文字列を半角に正規化
        const normalizedClean = _stjToHalfWidth(clean);
        for (const e of list) {
            const kw = getEntryKeyword(e);
            if (!kw) continue;
            const normalizedKw = _stjToHalfWidth(kw);
            if (normalizedKw === normalizedClean) return e;
        }

        const lowerClean = normalizedClean.toLowerCase();
        for (const e of list) {
            const kw = getEntryKeyword(e);
            if (!kw) continue;
            const normalizedKw = _stjToHalfWidth(kw);
            if (normalizedKw.toLowerCase() === lowerClean) return e;
        }
        return null;
    }

    async function _stjBuildChoiceGraph(imageMap) {
        const empty = { children: new Map(), parents: new Map(), allNodes: new Set() };
        const worldName = getCharacterWorldInfoName();
        if (!worldName) return empty;

        let entries;
        try {
            entries = await loadWorldInfoEntries(worldName);
        } catch (e) {
            return empty;
        }
        if (!entries) return empty;

        const list = Array.isArray(entries) ? entries : Object.values(entries);
        const entryMap = new Map();
        for (const entry of list) {
            const kw = getEntryKeyword(entry);
            if (kw) entryMap.set(kw, entry);
        }

        const allNodes = new Set();
        for (const kw of Object.keys(imageMap)) {
            if (kw === 'default' || kw === 'thumbnail') continue;
            if (!kw || !kw.trim()) continue;
            allNodes.add(kw);
        }

        const children = new Map();
        const parents = new Map();

        for (const kw of allNodes) {
            const entry = entryMap.get(kw);
            if (!entry) { children.set(kw, []); continue; }

            const lex = getLexDataFor(worldName, entry.uid, entry);
            const choices = Array.isArray(lex.choices) ? lex.choices : [];
            const childKws = [];

            for (const choiceStr of choices) {
                let target = null;
                const num = _stjExtractChoiceNumber(choiceStr);
                if (num) {
                    target = _stjFindEntryByChoice(list, num);
                }
                if (!target) {
                    target = _stjFindEntryByKeywordLoose(list, choiceStr);
                }
                if (!target) continue;

                const targetKw = getEntryKeyword(target);
                if (!targetKw || !allNodes.has(targetKw)) continue;
                if (childKws.includes(targetKw)) continue;
                childKws.push(targetKw);
                if (!parents.has(targetKw)) parents.set(targetKw, []);
                parents.get(targetKw).push(kw);
            }
            children.set(kw, childKws);
        }

        return { children, parents, allNodes };
    }

    function _stjComputeTreeLayout(graph) {
        const { children, parents, allNodes } = graph;
        const positions = new Map();
        const visited = new Set();
        let cursorY = 0;

        function layoutSubtree(node, depth) {
            if (visited.has(node)) return null;
            visited.add(node);

            const kids = (children.get(node) || []).filter(k => !visited.has(k));
            if (kids.length === 0) {
                const y = cursorY;
                positions.set(node, {
                    x: depth * (STJ_TREE_CELL_W + STJ_TREE_H_GAP),
                    y,
                });
                cursorY += STJ_TREE_CELL_H + STJ_TREE_V_GAP;
                return { top: y, bottom: y + STJ_TREE_CELL_H };
            }

            const kidBounds = [];
            for (const kid of kids) {
                const b = layoutSubtree(kid, depth + 1);
                if (b) kidBounds.push(b);
            }

            if (kidBounds.length === 0) {
                const y = cursorY;
                positions.set(node, {
                    x: depth * (STJ_TREE_CELL_W + STJ_TREE_H_GAP),
                    y,
                });
                cursorY += STJ_TREE_CELL_H + STJ_TREE_V_GAP;
                return { top: y, bottom: y + STJ_TREE_CELL_H };
            }

            const top = kidBounds[0].top;
            const bottom = kidBounds[kidBounds.length - 1].bottom;
            const centerY = (top + bottom - STJ_TREE_CELL_H) / 2;
            positions.set(node, {
                x: depth * (STJ_TREE_CELL_W + STJ_TREE_H_GAP),
                y: centerY,
            });
            return {
                top: Math.min(top, centerY),
                bottom: Math.max(bottom, centerY + STJ_TREE_CELL_H),
            };
        }

        const roots = [];
        const isolated = [];
        for (const kw of allNodes) {
            const hasParent = parents.has(kw) && parents.get(kw).length > 0;
            const hasChild = (children.get(kw) || []).length > 0;
            if (!hasParent) {
                if (hasChild) roots.push(kw);
                else isolated.push(kw);
            }
        }
        roots.sort();
        isolated.sort();

        for (const root of roots) {
            layoutSubtree(root, 0);
            cursorY += STJ_TREE_V_GAP * 2;
        }

        for (const node of isolated) {
            positions.set(node, { x: 0, y: cursorY });
            cursorY += STJ_TREE_CELL_H + STJ_TREE_V_GAP;
        }

        const unvisited = [...allNodes].filter(k => !visited.has(k));
        for (const node of unvisited) {
            positions.set(node, { x: 0, y: cursorY });
            cursorY += STJ_TREE_CELL_H + STJ_TREE_V_GAP;
        }

        return { positions, children };
    }

    function _stjGetAcyclicTreeGraph(graph) {
        const nodeSet = new Set(graph.allNodes);
        const children = new Map();
        const parents = new Map([...nodeSet].map(node => [node, []]));
        const visited = new Set();
        const visiting = new Set();

        const visit = (node) => {
            visited.add(node);
            visiting.add(node);
            const kids = [];
            for (const child of graph.children.get(node) || []) {
                if (!nodeSet.has(child) || visiting.has(child)) continue;
                kids.push(child);
                if (!visited.has(child)) visit(child);
            }
            visiting.delete(node);
            children.set(node, kids);
            for (const child of kids) parents.get(child).push(node);
        };

        const indegree = new Map([...nodeSet].map(node => [node, 0]));
        for (const node of nodeSet) {
            for (const child of graph.children.get(node) || []) {
                if (nodeSet.has(child)) indegree.set(child, indegree.get(child) + 1);
            }
        }
        const startNodes = [
            ...[...nodeSet].filter(node => indegree.get(node) === 0).sort(),
            ...[...nodeSet].filter(node => indegree.get(node) !== 0).sort(),
        ];
        for (const node of startNodes) {
            if (!visited.has(node)) visit(node);
        }
        return { children, parents, allNodes: nodeSet };
    }

    function _stjComputeTreeLayoutLayered(graph) {
        const { children, parents, allNodes } = graph;
        const nodes = [...allNodes];
        const nodeSet = new Set(nodes);
        const validChildren = new Map();
        const validParents = new Map();
        const adjacency = new Map();
        const spacing = STJ_TREE_CELL_H + STJ_TREE_V_GAP;

        for (const node of nodes) {
            const kids = [...new Set((children.get(node) || []).filter(k => nodeSet.has(k)))];
            const pars = [...new Set((parents.get(node) || []).filter(p => nodeSet.has(p)))];
            validChildren.set(node, kids);
            validParents.set(node, pars);
            adjacency.set(node, new Set([...kids, ...pars]));
        }

        const components = [];
        const componentSeen = new Set();
        for (const node of nodes) {
            if (componentSeen.has(node)) continue;
            const component = [];
            const queue = [node];
            componentSeen.add(node);
            while (queue.length > 0) {
                const current = queue.shift();
                component.push(current);
                for (const next of adjacency.get(current)) {
                    if (componentSeen.has(next)) continue;
                    componentSeen.add(next);
                    queue.push(next);
                }
            }
            components.push(component);
        }

        const positions = new Map();
        const isolated = [];
        let cursorY = 0;
        let hasCycle = false;

        for (const component of components) {
            const componentSet = new Set(component);
            if (component.length === 1 && adjacency.get(component[0]).size === 0) {
                isolated.push(component[0]);
                continue;
            }

            const indegree = new Map(
                component.map(node => [node, validParents.get(node).filter(parent => componentSet.has(parent)).length])
            );
            const roots = component.filter(node => indegree.get(node) === 0).sort();
            const queue = [...roots];
            const order = [];
            while (queue.length > 0) {
                const node = queue.shift();
                order.push(node);
                for (const child of validChildren.get(node)) {
                    if (!componentSet.has(child)) continue;
                    indegree.set(child, indegree.get(child) - 1);
                    if (indegree.get(child) === 0) queue.push(child);
                }
            }
            if (order.length !== component.length) {
                hasCycle = true;
                break;
            }

            const depth = new Map();
            for (const node of order) {
                const pars = validParents.get(node).filter(parent => componentSet.has(parent));
                depth.set(node, pars.length > 0
                    ? Math.max(...pars.map(parent => (depth.get(parent) ?? 0) + 1))
                    : 0);
            }

            const layers = new Map();
            for (const node of order) {
                const d = depth.get(node);
                if (!layers.has(d)) layers.set(d, []);
                layers.get(d).push(node);
            }

            const rank = new Map();
            const visit = (node) => {
                if (rank.has(node)) return;
                rank.set(node, rank.size);
                for (const child of validChildren.get(node)) {
                    if (componentSet.has(child)) visit(child);
                }
            };
            roots.forEach(visit);
            [...component].sort().forEach(visit);
            for (const layer of layers.values()) {
                layer.sort((a, b) => rank.get(a) - rank.get(b));
            }

            const layerPositions = new Map();
            for (const [d, layer] of layers) {
                layer.forEach((node, index) => {
                    layerPositions.set(node, {
                        x: d * (STJ_TREE_CELL_W + STJ_TREE_H_GAP),
                        y: index * spacing,
                    });
                });
            }

            const arrangeLayer = (d) => {
                const layer = layers.get(d);
                if (!layer || layer.length === 0) return;
                const sorted = [...layer].sort((a, b) => {
                    return rank.get(a) - rank.get(b);
                });
                const clusters = [];
                let cluster = [sorted[0]];
                for (let i = 1; i < sorted.length; i++) {
                    const previous = cluster[cluster.length - 1];
                    const gap = layerPositions.get(sorted[i]).y - layerPositions.get(previous).y;
                    if (gap < spacing - 0.001) {
                        cluster.push(sorted[i]);
                    } else {
                        clusters.push(cluster);
                        cluster = [sorted[i]];
                    }
                }
                clusters.push(cluster);
                for (const group of clusters) {
                    const center = group.reduce((sum, node) => sum + layerPositions.get(node).y, 0) / group.length;
                    group.forEach((node, index) => {
                        layerPositions.get(node).y = center + (index - (group.length - 1) / 2) * spacing;
                    });
                }
                const ordered = [...layer].sort((a, b) => {
                    return rank.get(a) - rank.get(b);
                });
                const beforeAverage = ordered.reduce((sum, node) => sum + layerPositions.get(node).y, 0) / ordered.length;
                let previousY = -Infinity;
                for (const node of ordered) {
                    const nextY = Math.max(layerPositions.get(node).y, previousY + spacing);
                    layerPositions.get(node).y = nextY;
                    previousY = nextY;
                }
                const afterAverage = ordered.reduce((sum, node) => sum + layerPositions.get(node).y, 0) / ordered.length;
                const shift = beforeAverage - afterAverage;
                for (const node of ordered) layerPositions.get(node).y += shift;
            };

            const maxDepth = Math.max(...layers.keys());
            for (let iteration = 0; iteration < 12; iteration++) {
                for (let d = 1; d <= maxDepth; d++) {
                    const layer = layers.get(d);
                    if (!layer) continue;
                    const desired = new Map();
                    for (const node of layer) {
                        const pars = validParents.get(node).filter(parent =>
                            componentSet.has(parent) && depth.get(parent) < d
                        );
                        if (pars.length > 0) {
                            desired.set(node, pars.reduce((sum, parent) => sum + layerPositions.get(parent).y, 0) / pars.length);
                        }
                    }
                    for (const [node, y] of desired) layerPositions.get(node).y = y;
                    arrangeLayer(d);
                }
                for (let d = maxDepth - 1; d >= 0; d--) {
                    const layer = layers.get(d);
                    if (!layer) continue;
                    const desired = new Map();
                    for (const node of layer) {
                        const kids = validChildren.get(node).filter(child =>
                            componentSet.has(child) && depth.get(child) > d
                        );
                        if (kids.length > 0) {
                            desired.set(node, kids.reduce((sum, child) => sum + layerPositions.get(child).y, 0) / kids.length);
                        }
                    }
                    for (const [node, y] of desired) layerPositions.get(node).y = y;
                    arrangeLayer(d);
                }
            }

            const minY = Math.min(...component.map(node => layerPositions.get(node).y));
            const maxY = Math.max(...component.map(node => layerPositions.get(node).y + STJ_TREE_CELL_H));
            for (const node of component) {
                const pos = layerPositions.get(node);
                positions.set(node, { x: pos.x, y: pos.y - minY + cursorY });
            }
            cursorY += maxY - minY + STJ_TREE_V_GAP * 2;
        }

        if (hasCycle) {
            const layout = _stjComputeTreeLayoutLayered(_stjGetAcyclicTreeGraph(graph));
            return { positions: layout.positions, children };
        }

        for (const node of isolated.sort()) {
            positions.set(node, { x: 0, y: cursorY });
            cursorY += STJ_TREE_CELL_H + STJ_TREE_V_GAP;
        }
        return { positions, children };
    }

    function _stjTreeConnectionKey(parentKw, childKw) {
        return JSON.stringify([parentKw, childKw]);
    }

    function _stjGetReverseTreeConnections(positions, children) {
        const reverseConnections = new Set();
        for (const [parentKw, childKws] of children) {
            const parentPos = positions.get(parentKw);
            if (!parentPos) continue;
            for (const childKw of childKws) {
                const childPos = positions.get(childKw);
                if (childPos && childPos.x < parentPos.x + STJ_TREE_CELL_W) {
                    reverseConnections.add(_stjTreeConnectionKey(parentKw, childKw));
                }
            }
        }
        return reverseConnections;
    }

    function _stjGetTreeComponent(children, startKeyword) {
        const adjacency = new Map();
        for (const [parentKw, childKws] of children) {
            if (!adjacency.has(parentKw)) adjacency.set(parentKw, new Set());
            for (const childKw of childKws) {
                if (!adjacency.has(childKw)) adjacency.set(childKw, new Set());
                adjacency.get(parentKw).add(childKw);
                adjacency.get(childKw).add(parentKw);
            }
        }

        const component = new Set([startKeyword]);
        const queue = [startKeyword];
        for (let index = 0; index < queue.length; index++) {
            const current = queue[index];
            for (const next of adjacency.get(current) || []) {
                if (component.has(next)) continue;
                component.add(next);
                queue.push(next);
            }
        }
        return component;
    }

    function _stjGetReverseDotLayout(positions, connectionKeys) {
        const groups = new Map();
        const addToGroup = (keyword, side, key) => {
            if (!groups.has(keyword)) groups.set(keyword, { source: [], destination: [] });
            groups.get(keyword)[side].push(key);
        };
        for (const key of connectionKeys) {
            const [parentKw, childKw] = JSON.parse(key);
            addToGroup(childKw, 'source', key);
            addToGroup(parentKw, 'destination', key);
        }

        const layouts = new Map();
        for (const [keyword, sides] of groups) {
            const pos = positions.get(keyword);
            if (!pos) continue;
            for (const side of ['source', 'destination']) {
                const keys = [...sides[side]];
                keys.sort((leftKey, rightKey) => {
                    const leftOther = side === 'source' ? JSON.parse(leftKey)[0] : JSON.parse(leftKey)[1];
                    const rightOther = side === 'source' ? JSON.parse(rightKey)[0] : JSON.parse(rightKey)[1];
                    const leftPos = positions.get(leftOther);
                    const rightPos = positions.get(rightOther);
                    const leftY = leftPos?.y ?? Number.MAX_SAFE_INTEGER;
                    const rightY = rightPos?.y ?? Number.MAX_SAFE_INTEGER;
                    const leftX = leftPos?.x ?? Number.MAX_SAFE_INTEGER;
                    const rightX = rightPos?.x ?? Number.MAX_SAFE_INTEGER;
                    return leftY - rightY || leftX - rightX || (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0);
                });
                const count = keys.length;
                const availableHeight = Math.max(0,
                    STJ_TREE_CELL_H - STJ_REVERSE_DOT_INSET * 2 - STJ_REVERSE_DOT_RADIUS * 2);
                const spacing = count > 1
                    ? Math.min(STJ_REVERSE_DOT_SPACING, availableHeight / (count - 1))
                    : 0;
                const centerY = pos.y + STJ_TREE_CELL_H / 2;
                const startY = centerY - (count - 1) * spacing / 2;
                keys.forEach((key, index) => {
                    if (!layouts.has(key)) layouts.set(key, {});
                    layouts.get(key)[side] = {
                        x: side === 'source'
                            ? pos.x + STJ_TREE_CELL_W - STJ_REVERSE_DOT_INSET
                            : pos.x + STJ_REVERSE_DOT_INSET,
                        y: startY + index * spacing,
                    };
                });
            }
        }
        return layouts;
    }

    function _stjDrawConnections(container, positions, children, additionalReverseConnections = null) {
        const old = container.querySelector(':scope > .stj-tree-svg');
        if (old) old.remove();
        const oldDots = container.querySelector(':scope > .stj-tree-dots-svg');
        if (oldDots) oldDots.remove();

        const cells = Array.from(container.querySelectorAll(':scope > .stj-keyword-item'));
        cells.forEach(cell => {
            cell.classList.remove('stj-reverse-connection');
            cell.style.removeProperty('--stj-reverse-color');
        });
        const reverseConnections = _stjGetReverseTreeConnections(positions, children);
        for (const key of additionalReverseConnections || []) reverseConnections.add(key);
        const reverseConnectionKeys = [...reverseConnections].sort();
        const reverseConnectionColors = new Map(reverseConnectionKeys.map((key, index) => [
            key,
            STJ_REVERSE_CONNECTION_COLORS[index % STJ_REVERSE_CONNECTION_COLORS.length],
        ]));
        const reverseDotLayout = _stjGetReverseDotLayout(positions, reverseConnectionKeys);

        let maxX = 0, maxY = 0;
        for (const pos of positions.values()) {
            maxX = Math.max(maxX, pos.x + STJ_TREE_CELL_W);
            maxY = Math.max(maxY, pos.y + STJ_TREE_CELL_H);
        }
        const svgW = maxX + STJ_TREE_PADDING;
        const svgH = maxY + STJ_TREE_PADDING;

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.classList.add('stj-tree-svg');
        svg.setAttribute('width', String(svgW));
        svg.setAttribute('height', String(svgH));
        svg.style.width = svgW + 'px';
        svg.style.height = svgH + 'px';

        const dotSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        dotSvg.classList.add('stj-tree-dots-svg');
        dotSvg.setAttribute('width', String(svgW));
        dotSvg.setAttribute('height', String(svgH));
        dotSvg.style.width = svgW + 'px';
        dotSvg.style.height = svgH + 'px';
        dotSvg.style.transform = 'scale(var(--stj-tree-scale, 1))';

        for (const key of reverseConnectionKeys) {
            const [parentKw, childKw] = JSON.parse(key);
            const color = reverseConnectionColors.get(key) || STJ_REVERSE_CONNECTION_COLORS[0];
            const dotLayout = reverseDotLayout.get(key);
            const sourcePoint = dotLayout?.source;
            const destinationPoint = dotLayout?.destination;
            if (sourcePoint && destinationPoint) {
                const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
                line.classList.add('stj-reverse-connection-line');
                line.setAttribute('x1', String(sourcePoint.x));
                line.setAttribute('y1', String(sourcePoint.y));
                line.setAttribute('x2', String(destinationPoint.x));
                line.setAttribute('y2', String(destinationPoint.y));
                line.setAttribute('fill', 'none');
                line.setAttribute('stroke', color);
                line.setAttribute('stroke-opacity', '0.35');
                line.setAttribute('stroke-width', '4');
                line.setAttribute('stroke-linecap', 'round');
                line.dataset.connectionKey = key;
                svg.appendChild(line);
            }

            if (dotLayout) {
                for (const side of ['source', 'destination']) {
                    const point = dotLayout[side];
                    if (!point) continue;
                    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
                    circle.classList.add('stj-reverse-dot');
                    circle.setAttribute('cx', String(point.x));
                    circle.setAttribute('cy', String(point.y));
                    circle.setAttribute('r', String(STJ_REVERSE_DOT_RADIUS));
                    circle.setAttribute('fill', color);
                    circle.dataset.connectionKey = key;
                    circle.dataset.side = side;
                    dotSvg.appendChild(circle);
                }
            }
        }

        for (const [parentKw, childKws] of children) {
            const parentPos = positions.get(parentKw);
            if (!parentPos) continue;
            for (const childKw of childKws) {
                const childPos = positions.get(childKw);
                if (!childPos) continue;

                const sz = 14;
                const x1 = parentPos.x + STJ_TREE_CELL_W;
                const y1 = parentPos.y + STJ_TREE_CELL_H / 2;
                const x2 = childPos.x;
                const y2 = childPos.y + STJ_TREE_CELL_H / 2;
                if (reverseConnections.has(_stjTreeConnectionKey(parentKw, childKw))) {
                    continue;
                }
                const dx = x2 - x1;
                const dy = y2 - y1;
                const length = Math.hypot(dx, dy);
                const ux = length > 0 ? dx / length : 1;
                const uy = length > 0 ? dy / length : 0;
                const lineEndX = x2 - ux * sz / 2;
                const lineEndY = y2 - uy * sz / 2;

                const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                path.setAttribute('d', `M ${x1} ${y1} L ${lineEndX} ${lineEndY}`);
                path.setAttribute('stroke', '#eee');
                path.setAttribute('stroke-width', '4');
                path.setAttribute('fill', 'none');
                path.setAttribute('stroke-linejoin', 'round');
                svg.appendChild(path);

                const baseX = x2 - ux * sz;
                const baseY = y2 - uy * sz;
                const wing = sz / 1.5;
                const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
                arrow.setAttribute('points',
                    `${x2},${y2} ${baseX - uy * wing},${baseY + ux * wing} ${baseX + uy * wing},${baseY - ux * wing}`);
                arrow.setAttribute('fill', '#ffffff');
                svg.appendChild(arrow);
            }
        }

        container.insertBefore(svg, container.firstChild);
        if (reverseConnectionKeys.length > 0) container.appendChild(dotSvg);
    }

    let _stjTreeLayoutInFlight = false;
    let _stjTreeLayoutPending = false;
    let _stjLastGraphSignature = '';

    function _stjBuildGraphSignature(graph) {
        if (!graph) return '';
        const nodes = Array.from(graph.allNodes || []).sort();
        const edges = [];
        for (const [parentKw, childKws] of (graph.children || new Map()).entries()) {
            for (const childKw of (childKws || [])) {
                edges.push(`${parentKw}->${childKw}`);
            }
        }
        edges.sort();
        return `${nodes.join('|')}#${edges.join(',')}`;
    }

    function _stjSyncStandalonePanel(containerEl, graph) {
        const panelBody = document.getElementById('stj_standalone_body');
        if (!panelBody || !containerEl) return;

        const connectedSet = new Set();
        for (const [parentKw, childKws] of (graph?.children || new Map()).entries()) {
            if (Array.isArray(childKws) && childKws.length > 0) {
                connectedSet.add(parentKw);
                for (const c of childKws) connectedSet.add(c);
            }
        }
        for (const [childKw, parentKws] of (graph?.parents || new Map()).entries()) {
            if (Array.isArray(parentKws) && parentKws.length > 0) {
                connectedSet.add(childKw);
                for (const p of parentKws) connectedSet.add(p);
            }
        }

        panelBody.innerHTML = '';
        const sourceCells = Array.from(containerEl.querySelectorAll(':scope > .stj-keyword-item'));
        const standaloneCells = sourceCells.filter(cell => {
            const kw = getCellKeyword(cell).trim();
            return !kw || !connectedSet.has(kw);
        });

        if (standaloneCells.length === 0) {
            const emptyEl = document.createElement('div');
            emptyEl.className = 'stj-standalone-empty';
            emptyEl.textContent = _t('stj.standalone.empty', '独立セルはありません');
            panelBody.appendChild(emptyEl);
            syncStandaloneContainerTopState();
            return;
        }

        standaloneCells.forEach((cell, idx) => {
            cell.dataset.stjIsStandaloneCell = '1';
            const card = document.createElement('div');
            card.className = 'stj-keyword-item stj-standalone-cell-item';
            card.setAttribute('data-keyword', getCellKeyword(cell));
            card.setAttribute('data-image-list', cell.getAttribute('data-image-list') || '[]');
            card.setAttribute('data-entry-uid', getCellUid(cell));
            card._stjSourceCell = cell;
            
            const previewDiv = document.createElement('div');
            previewDiv.className = 'stj-image-preview';
            previewDiv.id = `stj_standalone_preview_${idx}`;
            previewDiv.style.position = 'relative';
        
            const ph = document.createElement('div');
            ph.className = 'stj-preview-text';
            ph.textContent = _t('stj.preview.placeholder', 'プレビュー');
            previewDiv.appendChild(ph);
        
            const kwDisplay = document.createElement('div');
            kwDisplay.className = 'stj-keyword-display';
            kwDisplay.textContent = getCellKeyword(cell);
        
            card.appendChild(previewDiv);
            card.appendChild(kwDisplay);
            panelBody.appendChild(card);
        
            // ★ 追加: 独立セルをドロップターゲットとして設定
            if (card.dataset.gicDropReady !== '1') {
                card.dataset.gicDropReady = '1';
                card.addEventListener('dragenter', (e) => {
                    if (!window.__gicDragInProgress) return;
                    e.preventDefault();
                    e.stopPropagation();
                    card.classList.add('stj-drop-target');
                });
                card.addEventListener('dragover', (e) => {
                    if (!window.__gicDragInProgress) return;
                    e.preventDefault();
                    e.stopPropagation();
                    card.classList.add('stj-drop-target');
                });
                card.addEventListener('dragleave', (e) => {
                    if (!window.__gicDragInProgress) return;
                    if (e.relatedTarget && card.contains(e.relatedTarget)) return;
                    card.classList.remove('stj-drop-target');
                });
            }
        
            card.addEventListener('click', (e) => {
                if (e.target.closest('button')) return;
                if (isDialogActive) return;
                openCellModal(cell);
            });
        
            const charName = document.getElementById('stj_char_name_display')?.textContent || '';
            updateImagePreview(previewDiv.id, charName, getCellImages(cell).join(','));
        });
        syncStandaloneContainerTopState();
    }

    async function _stjApplyTreeLayout(options = {}) {
        if (_stjTreeLayoutInFlight) {
            _stjTreeLayoutPending = true;
            _stjTreeLayoutOptions = { ..._stjTreeLayoutOptions, ...options };
            return;
        }
        _stjTreeLayoutInFlight = true;

        try {
            const container = document.getElementById('stj_keywords_container');
            if (!container) return;
            if (container.offsetParent === null) return;

            container.classList.add('stj-tree-mode');
            updateTreeHorizontalScrollbar(container);
            const startCharName = document.getElementById('stj_char_name_display')?.textContent;
            if (!startCharName) return;
            // 前回の独立セル・特殊要素の配置を一旦リセットしてから再計算
            container.querySelectorAll('.stj-tree-bottom-left-other .stj-keyword-item, .stj-standalone-cell-item').forEach((cell) => {
                delete cell.dataset.stjIsOtherCell;
                delete cell.dataset.stjIsStandaloneCell;
                if (cell.classList.contains('stj-standalone-cell-item')) {
                    cell.remove();
                    return;
                }
                container.appendChild(cell);
            });

            const imageMap = {};
            let cellCount = 0;
            container.querySelectorAll(':scope > .stj-keyword-item').forEach(cell => {
                cellCount++;
                const kw = getCellKeyword(cell).trim();
                if (kw) imageMap[kw] = getCellImages(cell);
            });
 
            if (Object.keys(imageMap).length === 0) {
                container.classList.add('stj-tree-mode');
                container.querySelectorAll(':scope > .stj-keyword-item').forEach(cell => {
                    cell.style.position = 'absolute';
                    cell.style.left = '0px';
                    cell.style.top = '0px';
                    cell.style.width = STJ_TREE_CELL_W + 'px';
                    cell.style.height = STJ_TREE_CELL_H + 'px';
                });
                const emptySig = `cells:${cellCount}#`;
                const prevHeight = parseFloat(container.style.height) || 0;
                const graphChanged = _stjLastGraphSignature !== emptySig;
                _stjLastGraphSignature = emptySig;
                applyTreeScaleToContainer(container);
                if (!graphChanged && prevHeight > 0) {
                    container.style.setProperty('min-height', `${prevHeight}px`);
                    container.style.setProperty('height', `${prevHeight}px`);
                }
                return;
            }

            const graph = await _stjBuildChoiceGraph(imageMap);
 
            const endCharName = document.getElementById('stj_char_name_display')?.textContent;
            if (endCharName !== startCharName) return;
            if (!document.body.contains(container)) return;

            const nextSignature = `cells:${cellCount}#${_stjBuildGraphSignature(graph)}`;
            const graphOrCellChanged = _stjLastGraphSignature !== nextSignature;
            const prevHeight = parseFloat(container.style.height) || 0;
            _stjLastGraphSignature = nextSignature;
 
            const { positions, children } = _stjComputeTreeLayoutLayered(graph);

            const connectedSet = new Set();
            for (const [parentKw, childKws] of (graph?.children || new Map()).entries()) {
                if (Array.isArray(childKws) && childKws.length > 0) {
                    connectedSet.add(parentKw);
                    for (const c of childKws) connectedSet.add(c);
                }
            }
            for (const [childKw, parentKws] of (graph?.parents || new Map()).entries()) {
                if (Array.isArray(parentKws) && parentKws.length > 0) {
                    connectedSet.add(childKw);
                    for (const p of parentKws) connectedSet.add(p);
                }
            }

            const reverseConnections = _stjGetReverseTreeConnections(positions, children);

            container.querySelectorAll(':scope > .stj-keyword-item').forEach(cell => {
                const kw = getCellKeyword(cell).trim();
                if (!kw || !connectedSet.has(kw)) {
                    cell.dataset.stjIsStandaloneCell = '1';
                    cell.style.setProperty('display', 'none', 'important');
                } else {
                    delete cell.dataset.stjIsStandaloneCell;
                    cell.style.removeProperty('display');
                }
            });

            let hasConnectedPos = false;
            let maxX = 0, maxY = STJ_TREE_CELL_H, minX = 0, minY = 0;
            for (const [kw, pos] of positions.entries()) {
                if (!connectedSet.has(kw)) continue;

                if (!hasConnectedPos) {
                    minX = pos.x;
                    minY = pos.y;
                    maxX = pos.x + STJ_TREE_CELL_W;
                    maxY = pos.y + STJ_TREE_CELL_H;
                    hasConnectedPos = true;
                } else {
                    maxX = Math.max(maxX, pos.x + STJ_TREE_CELL_W);
                    maxY = Math.max(maxY, pos.y + STJ_TREE_CELL_H);
                    minX = Math.min(minX, pos.x);
                    minY = Math.min(minY, pos.y);
                }
            }
            const offsetX = STJ_TREE_PADDING - minX;
            const offsetY = STJ_TREE_PADDING - minY;

            const unpositioned = [];
            container.querySelectorAll(':scope > .stj-keyword-item').forEach(cell => {
                if (cell.dataset.stjIsStandaloneCell === '1') {
                    cell.style.setProperty('display', 'none', 'important');
                    return;
                }
                cell.style.removeProperty('display');
                const kw = getCellKeyword(cell).trim();
                const pos = kw ? positions.get(kw) : null;
                if (pos) {
                    const baseL = pos.x + offsetX;
                    const baseT = pos.y + offsetY;
                    cell.dataset.stjBaseLeft = String(baseL);
                    cell.dataset.stjBaseTop = String(baseT);
                    cell.dataset.stjBaseWidth = String(STJ_TREE_CELL_W);
                    cell.dataset.stjBaseHeight = String(STJ_TREE_CELL_H);
                    cell.style.position = 'absolute';
                    cell.style.left = baseL + 'px';
                    cell.style.top = baseT + 'px';
                    cell.style.width = STJ_TREE_CELL_W + 'px';
                    cell.style.height = STJ_TREE_CELL_H + 'px';
                } else {
                    unpositioned.push(cell);
                }
            });

            const totalWidth = Math.max(300, maxX - minX + STJ_TREE_PADDING * 2);
            const totalHeight = Math.max(120, maxY - minY + STJ_TREE_PADDING * 2);
 
            delete container.dataset.stjBaseMinW;
            delete container.dataset.stjBaseMinH;
            container.style.width = totalWidth + 'px';
            container.style.height = totalHeight + 'px';
            container.style.minWidth = totalWidth + 'px';
            container.style.minHeight = totalHeight + 'px';
            container.dataset.stjTreeBottom = String(Math.ceil(totalHeight - STJ_TREE_PADDING));

            const offsetPositions = new Map();
            for (const [kw, pos] of positions.entries()) {
                if (!connectedSet.has(kw)) continue;
                offsetPositions.set(kw, {
                    x: pos.x + offsetX,
                    y: pos.y + offsetY,
                });
            }

            _stjDrawConnections(container, offsetPositions, children, reverseConnections);

            applyTreeScaleToContainer(container);
            container.dataset.stjBaseMinW = String(totalWidth);
            container.dataset.stjBaseMinH = String(totalHeight);
            _stjSyncStandalonePanel(container, graph);
            const currentH = parseFloat(container.style.height) || 0;
            if (!graphOrCellChanged && prevHeight > 0 && prevHeight <= currentH) {
                container.style.setProperty('min-height', `${prevHeight}px`);
                container.style.setProperty('height', `${prevHeight}px`);
            }
            if (!options.suppressReconcile) {
                try {
                    reconcileOrphanedKeywordImages(startCharName);
                } catch (err) {
                    console.warn('[STJ Editor] ツリー照合エラー:', err);
                }
            }
        } catch (e) {
            console.warn('[STJ Editor] ツリーレイアウト適用エラー:', e);
        } finally {
            scheduleTreeHorizontalScrollbarUpdate(document.getElementById('stj_keywords_container'));
            _stjTreeLayoutInFlight = false;
            if (_stjTreeLayoutPending) {
                _stjTreeLayoutPending = false;
                _stjScheduleTreeLayout();
            }
            _stjScheduleStartEntryRefresh();
        }
    }

    let _stjTreeLayoutTimer = null;
    let _stjTreeLayoutOptions = {};
    function _stjScheduleTreeLayout(options = {}) {
        _stjTreeLayoutOptions = { ..._stjTreeLayoutOptions, ...options };
        if (_stjTreeLayoutTimer) clearTimeout(_stjTreeLayoutTimer);
        _stjTreeLayoutTimer = setTimeout(() => {
            _stjTreeLayoutTimer = null;
            const layoutOptions = _stjTreeLayoutOptions;
            _stjTreeLayoutOptions = {};
            _stjApplyTreeLayout(layoutOptions).catch(e => console.warn('[STJ Editor] ツリーレイアウトエラー:', e));
        }, 100);
    }

    let _stjStartEntryRefreshTimer = null;
    let _stjStartEntryRefreshGeneration = 0;

    function _stjApplyStartEntryDecoration(startEntry) {
        const container = document.getElementById('stj_keywords_container');
        if (!container) return;
        const entry = startEntry && typeof startEntry === 'object' ? startEntry.entry : null;
        const uid = startEntry && typeof startEntry === 'object' && startEntry.uid !== undefined
            ? String(startEntry.uid)
            : '';
        const name = typeof startEntry === 'string' ? startEntry : startEntry?.name;
        const keywords = new Set();
        if (name) keywords.add(String(name).trim());
        if (entry?.comment) keywords.add(String(entry.comment).trim());
        const entryKeys = window.LorebookExpansion?.getEntryKeys?.(entry) || [];
        for (const key of entryKeys) {
            const keyword = String(key ?? '').trim();
            if (keyword) keywords.add(keyword);
        }
        for (const cell of container.querySelectorAll(':scope > .stj-keyword-item')) {
            const cellUid = getCellUid(cell);
            const keyword = getCellKeyword(cell).trim();
            const matched = !!startEntry && (
                (uid && cellUid === uid) || keywords.has(keyword)
            );
            cell.classList.toggle('stj-start-entry', matched);
        }
    }

    async function _stjRefreshStartEntryDecoration() {
        const generation = ++_stjStartEntryRefreshGeneration;
        const container = document.getElementById('stj_keywords_container');
        if (!container) return;
        const worldName = getCharacterWorldInfoName()
            || window.LorebookExpansion?.getChoicesWorldName?.()
            || window.LorebookExpansion?.getCurrentWorldName?.()
            || '';
        let startEntry = null;
        try {
            startEntry = await window.LorebookExpansion?.getStartEntry?.(worldName);
        } catch (error) {
            console.warn('[STJ Editor] 開始エントリ装飾の取得エラー:', error);
        }
        if (generation !== _stjStartEntryRefreshGeneration) return;
        _stjApplyStartEntryDecoration(startEntry);
    }

    function _stjScheduleStartEntryRefresh() {
        if (_stjStartEntryRefreshTimer) clearTimeout(_stjStartEntryRefreshTimer);
        _stjStartEntryRefreshTimer = setTimeout(() => {
            _stjStartEntryRefreshTimer = null;
            _stjRefreshStartEntryDecoration().catch(error => {
                console.warn('[STJ Editor] 開始エントリ装飾エラー:', error);
            });
        }, 100);
    }

    function populateFormFromImageMap(imageMap, preserveOrder = false) {
        const toFileNames = (val) => {
            if (val === null || val === undefined) return [];
            const arr = Array.isArray(val) ? val : [val];
            return arr
                .filter(p => p !== null && p !== undefined)
                .map(p => extractFileNameFromPath(p))
                .filter(Boolean);
        };

        restoreSpecialPreviewsToOrigin();

        const defaultCell = document.querySelector('.stj-special-item:nth-child(1)');
        if (defaultCell) {
            const files = imageMap.default !== undefined ? toFileNames(imageMap.default) : [];
            setCellImages(defaultCell, files);
            updateCellPreview(defaultCell);
        }

        const thumbnailCell = document.querySelector('.stj-special-item:nth-child(2)');
        if (thumbnailCell) {
            const files = imageMap.thumbnail !== undefined ? toFileNames(imageMap.thumbnail) : [];
            setCellImages(thumbnailCell, files);
            updateCellPreview(thumbnailCell);
        }

        const container = document.getElementById('stj_keywords_container');
        if (!container) return;
        const activeKeys = Object.keys(imageMap).filter(k => k !== 'default' && k !== 'thumbnail');

        if (preserveOrder) {
            const existingItems = Array.from(container.querySelectorAll('.stj-keyword-item'));
            const itemMapByKeyword = new Map();

            existingItems.forEach(item => {
                const kw = getCellKeyword(item);
                if (kw) {
                    itemMapByKeyword.set(kw, item);
                }
            });

            const unmatchedItems = existingItems.filter(item => !activeKeys.includes(getCellKeyword(item)));

            activeKeys.forEach((key, index) => {
                let item = itemMapByKeyword.get(key);

                if (!item && unmatchedItems.length > 0) {
                    item = unmatchedItems.shift();
                    setCellKeyword(item, key);
                }

                if (item) {
                    const files = toFileNames(imageMap[key]);
                    setCellImages(item, files);
                    updateCellPreview(item);
                    container.appendChild(item);
                } else {
                    addKeywordRowWithData(container, index, { keyword: key, images: toFileNames(imageMap[key]) });
                }
            });

            unmatchedItems.forEach(item => item.remove());

            if (container.querySelectorAll('.stj-keyword-item').length === 0) {
                addKeywordRowWithData(container, 0, { keyword: '', images: [] });
            }
        } else {
            container.innerHTML = '';
            let index = 0;
            activeKeys.forEach(key => {
                addKeywordRowWithData(container, index, { keyword: key, images: toFileNames(imageMap[key]) });
                index++;
            });
            if (index === 0) {
                addKeywordRowWithData(container, 0, { keyword: '', images: [] });
            }
        }
        _stjScheduleTreeLayout();
    }

    function setupPreviewListeners() { updatePreview(); }

    function updatePreview() {
        document.querySelectorAll('.stj-keyword-item, .stj-special-item').forEach(cell => {
            updateCellPreview(cell);
        });
    }

    async function updateImagePreview(previewIdOrEl, charName, rawValue, targetIndex = 0) {
        const previewEl =
            typeof previewIdOrEl === 'string'
                ? document.getElementById(previewIdOrEl)
                : previewIdOrEl;
    
        if (!previewEl) return;
    
        previewEl.style.position = 'relative';
    
        const myGen = (previewLoadGen.get(previewEl) || 0) + 1;
        previewLoadGen.set(previewEl, myGen);

        let placeholder = previewEl.querySelector(':scope > .stj-preview-text');
        if (!placeholder) {
            placeholder = document.createElement('div');
            placeholder.className = 'stj-preview-text';
            placeholder.textContent = _t('stj.preview.placeholder', 'プレビュー');
            previewEl.insertBefore(placeholder, previewEl.firstChild);
        }
        if (!placeholder.dataset.originalText) {
            placeholder.dataset.originalText =
                (placeholder.textContent || _t('stj.preview.placeholder', 'プレビュー')).trim()
                || _t('stj.preview.placeholder', 'プレビュー');
        }

        const removeMedia = () => previewEl.querySelectorAll(':scope > img, :scope > video, :scope > .stj-video-badge').forEach(el => {
            if (el.tagName === 'VIDEO') {
                try { el.pause(); } catch (e) { /* ignore */ }
            }
            el.remove();
        });
        const removeLoading = () => previewEl.querySelectorAll(':scope > .stj-preview-loading').forEach(el => el.remove());
        const placeholderShowNormal = () => {
            placeholder.textContent = placeholder.dataset.originalText;
            placeholder.classList.remove('stj-preview-error');
            placeholder.style.removeProperty('display');
        };
        const placeholderShowError = () => {
            placeholder.textContent = _t('stj.preview.missing_file', 'ファイルが見つかりません');
            placeholder.classList.add('stj-preview-error');
            placeholder.style.removeProperty('display');
        };
        const placeholderHide = () => {
            placeholder.style.setProperty('display', 'none', 'important');
            placeholder.classList.remove('stj-preview-error');
        };

        const imageNames = parseImageNames(rawValue);
        
        if (!charName) {
            return;
        }
        
        if (imageNames.length === 0) {
            removeMedia();
            removeLoading();
            attachVideoBadge(previewEl, false).catch(() => {});
            placeholderShowNormal();
            delete previewEl.dataset.currentIndex;
            delete previewEl.dataset.currentPath;
            return;
        }

        let currentIndex = targetIndex;
        if (currentIndex < 0) currentIndex = imageNames.length - 1;
        if (currentIndex >= imageNames.length) currentIndex = 0;
        previewEl.dataset.currentIndex = currentIndex;

        const fileName = extractFileNameFromPath(imageNames[currentIndex]);
        if (!fileName) {
            removeMedia(); removeLoading();
            attachVideoBadge(previewEl, false).catch(() => {});
            placeholderShowError();
            previewEl.dataset.currentPath = '__missing__';
            return;
        }

        const origFileName = resolveThumbToOriginal(fileName);

        const fullPath = await detectImageExtension(charName, fileName);
        if (previewLoadGen.get(previewEl) !== myGen) return;

        if (fullPath === null) {
            removeMedia(); removeLoading();
            attachVideoBadge(previewEl, false).catch(() => {});
            placeholderShowError();
            previewEl.dataset.currentPath = '__missing__';
            return;
        }

        if (previewEl.dataset.currentPath === fullPath) {
            attachVideoBadge(previewEl, isVideoUrl(fullPath), origFileName, charName).catch(() => {});
            placeholderHide();
            return;
        }

        removeMedia(); removeLoading(); placeholderHide();

        const loadingEl = document.createElement('div');
        loadingEl.className = 'stj-preview-loading';
        loadingEl.textContent = _t('stj.preview.loading', '読み込み中...');
        Object.assign(loadingEl.style, {
            position: 'absolute', top: '50%', left: '50%',
            transform: 'translate(-50%, -50%)', color: '#e2e8f0',
            fontSize: '13px', fontWeight: 'bold', padding: '6px 12px',
            background: 'rgba(0,0,0,0.65)', borderRadius: '4px',
            pointerEvents: 'none', zIndex: '20',
        });
        previewEl.appendChild(loadingEl);

        if (isVideoUrl(fullPath)) {
            const thumbUrl = await ensureThumbForEditor(fileName, charName);
            if (previewLoadGen.get(previewEl) !== myGen) { removeLoading(); return; }
            if (thumbUrl) {
                const img = new Image();
                img.src = thumbUrl;
                try {
                    if (typeof img.decode === 'function') await img.decode();
                    else await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
                } catch (e) { /* fall through to video */ }
                if (previewLoadGen.get(previewEl) === myGen) {
                    img.style.width = '100%'; img.style.height = '100%';
                    img.style.objectFit = 'contain'; img.style.display = 'block';
                    img.style.backgroundColor = 'transparent';
                    previewEl.appendChild(img);
                    attachVideoBadge(previewEl, true, origFileName, charName).catch(() => {});
                    previewEl.dataset.currentPath = fullPath;
                    removeLoading(); placeholderHide();
                    return;
                }
            }

            const video = document.createElement('video');
            video.setAttribute('muted', '');
            video.setAttribute('loop', '');
            video.setAttribute('playsinline', '');
            video.setAttribute('webkit-playsinline', '');
            video.setAttribute('preload', 'auto');
            video.muted = true;
            video.loop = true;
            video.playsInline = true;
            video.preload = 'auto';
            video.src = fullPath;

            await new Promise((resolve) => {
                let done = false;
                const finish = () => { if (done) return; done = true; resolve(); };
                video.addEventListener('loadeddata', () => {
                    try {
                        if (Number.isFinite(video.duration) && video.duration > 0.1) {
                            video.currentTime = Math.min(1, video.duration * 0.1);
                        } else {
                            video.currentTime = 0;
                        }
                    } catch (e) { /* ignore */ }
                    finish();
                }, { once: true });
                video.addEventListener('error', finish, { once: true });
                setTimeout(finish, 2500);
            });
            if (previewLoadGen.get(previewEl) !== myGen) { removeLoading(); return; }
            if (video.readyState === 0) {
                removeLoading();
                attachVideoBadge(previewEl, false).catch(() => {});
                placeholderShowError();
                previewEl.dataset.currentPath = '__missing__';
                return;
            }
            video.style.width = '100%'; video.style.height = '100%';
            video.style.objectFit = 'contain'; video.style.display = 'block';
            video.style.backgroundColor = 'transparent';
            previewEl.appendChild(video);
            attachVideoBadge(previewEl, true, origFileName, charName).catch(() => {});
            previewEl.dataset.currentPath = fullPath;
            removeLoading(); placeholderHide();
        } else {
            let displaySrc = fullPath;
        
            try {
                if (window.GicApi?.getStaticFrameUrl) {
                    const staticUrl = await window.GicApi.getStaticFrameUrl(
                        origFileName,
                        charName
                    );
        
                    if (previewLoadGen.get(previewEl) !== myGen) {
                        return;
                    }
        
                    if (staticUrl) {
                        displaySrc = staticUrl;
                    }
                }
            } catch (error) {
                console.warn(
                    '[STJ Editor] getStaticFrameUrl failed:',
                    error
                );
            }
        
            if (previewLoadGen.get(previewEl) !== myGen) {
                return;
            }
        
            const cacheKey = `${charName}:${displaySrc}`;
            let objectUrl = stjPreviewImageCache.get(cacheKey);
        
            if (!objectUrl) {
                try {
                    const response = await fetch(displaySrc, {
                        cache: 'force-cache'
                    });
        
                    if (previewLoadGen.get(previewEl) !== myGen) {
                        return;
                    }
        
                    if (response.ok) {
                        const blob = await response.blob();
                        objectUrl = URL.createObjectURL(blob);
                        stjPreviewImageCache.set(cacheKey, objectUrl);
                    }
                } catch (error) {
                    console.warn(
                        '[STJ Editor] preview image cache failed:',
                        error
                    );
                }
            }
        
            if (previewLoadGen.get(previewEl) !== myGen) {
                return;
            }
        
            const finalSrc = objectUrl || displaySrc;
        
            const img = new Image();
            img.src = finalSrc;
        
            try {
                await img.decode();
            } catch (error) {
                console.warn(
                    '[STJ Editor] image decode failed:',
                    error
                );
            }
        
            if (previewLoadGen.get(previewEl) !== myGen) {
                return;
            }
        
            img.style.width = '100%';
            img.style.height = '100%';
            img.style.objectFit = 'contain';
            img.style.display = 'block';
            img.style.backgroundColor = 'transparent';
        
            previewEl.appendChild(img);
        
            attachVideoBadge(previewEl, false, origFileName, charName).catch(
                () => {}
            );
        
            previewEl.dataset.currentPath = fullPath;
            removeLoading();
            placeholderHide();
        }
    }

    // stj_editor.js 内の buildImageMapFromForm 関数を以下のように置き換え
    function buildImageMapFromForm(charName, existingMap = null) {
        const imageMap = {};
        const editorCharName =
            document.getElementById('stj_char_name_display')?.textContent?.trim() ||
            detectCharacterNameFromDOM() ||
            '';
        const persistedDeletedKeys = window.ImageDisplayTombstones?.getDeletedKeys?.(charName) || new Set();
        const isDeleted = (key) => _explicitlyDeletedKeys.has(key) || persistedDeletedKeys.has(key);
        const toPaths = (names) => names.map(name => {
            const cleaned = extractFileNameFromPath(name);
            const resolved = resolveThumbToOriginal(cleaned);
            return `user/images/${charName}/${resolved}`;
        });
        const defaultCell = document.querySelector('.stj-special-item:nth-child(1)');
        const defaultImages = defaultCell ? getCellImages(defaultCell) : [];
        if (defaultImages.length > 0) {
            const paths = toPaths(defaultImages);
            imageMap.default = paths.length === 1 ? paths[0] : paths;
        }
        const thumbnailCell = document.querySelector('.stj-special-item:nth-child(2)');
        const thumbnailImages = thumbnailCell ? getCellImages(thumbnailCell) : [];
        if (thumbnailImages.length > 0) {
            const paths = toPaths(thumbnailImages);
            imageMap.thumbnail = paths.length === 1 ? paths[0] : paths;
        }
        document.querySelectorAll('#stj_keywords_container .stj-keyword-item').forEach(item => {
            const kw = getCellKeyword(item).trim();
            if (!kw || (editorCharName === charName && isDeleted(kw))) return;
            const images = getCellImages(item);
            const paths = toPaths(images);
            imageMap[kw] = paths.length === 0
                ? []
                : (paths.length === 1 ? paths[0] : paths);
        });
        
        if (existingMap && typeof existingMap === 'object') {
            // ★ 有効なキーワード集合を再構築
            const validKeywords = new Set(['default', 'thumbnail']);
            try {
                const worldName = getCharacterWorldInfoName();
                if (worldName) {
                    const entries = window.world_info?.[worldName]?.entries || {};
                    for (const entry of Object.values(entries)) {
                        const kw = getEntryKeyword(entry);
                        if (kw) validKeywords.add(String(kw).trim());
                        const keys = getEntryKeys(entry);
                        keys.forEach(k => {
                            const t = String(k).trim();
                            if (t) validKeywords.add(t);
                        });
                    }
                }
            } catch (e) { /* ignore */ }
            
            for (const [key, val] of Object.entries(existingMap)) {
                if (key in imageMap) continue;
                if (isDeleted(key)) continue;
                if (val === null || val === undefined) continue;
                if (Array.isArray(val) && val.length === 0) continue;
                if (typeof val === 'string' && val.trim() === '') continue;
                
                // ★ 実際のロアブックエントリに存在するキーワードのみ復元
                if (!validKeywords.has(key)) {
                    console.log(`[STJ Editor] 🚫 buildImageMapFromForm: ロアブックに存在しないキー "${key}" の復元を拒否`);
                    continue;
                }
                
                imageMap[key] = val;
            }
        }
        return imageMap;
    }

    function showCustomAlert(message) {
        const existingAlert = document.getElementById('stj_custom_alert');
        if (existingAlert) existingAlert.remove();
        const alertDiv = document.createElement('div');
        alertDiv.id = 'stj_custom_alert';
        alertDiv.textContent = message;
        document.body.appendChild(alertDiv);
        setTimeout(() => {
            alertDiv.style.opacity = '1';
            alertDiv.style.transform = 'translate(-50%, -50%) scale(1)';
        }, 10);
        setTimeout(() => {
            alertDiv.style.opacity = '0';
            alertDiv.style.transform = 'translate(-50%, -50%) scale(0.9)';
            setTimeout(() => {
                if (alertDiv.parentNode) alertDiv.parentNode.removeChild(alertDiv);
            }, 300);
        }, 3000);
    }

    function _doAutoSave() {
    // ★ 削除判定中は保留（判定完了後に再実行される）
    if (!_cellModalIsApplying && document.body.classList.contains('stj-cell-modal-editing')) {
        _cellModalHasPendingChanges = true;
        return;
    }
    if (_pendingDeleteUid || _pendingDeleteKw) {
        if (!_autoSaveTimer) {
            _autoSaveTimer = setTimeout(() => {
                _autoSaveTimer = null;
                _doAutoSave();
            }, 500);
        }
        return;
    }
    try {
        const nameEl = document.getElementById('stj_char_name_display');
        const charName = nameEl ? nameEl.textContent : '';
        if (!charName) return;

            if (_editorLoading) return;

            try {
                const ctx = getSTContext();
                const currentChar = ctx?.characters?.[ctx?.characterId] || ctx?.character;
                const currentCharName = currentChar?.name || '';
                if (currentCharName && currentCharName !== charName) return;
            } catch (e) { /* ignore */ }

            saveData({ silent: true });

            try {
                // ★ existingMap から _explicitlyDeletedKeys を事前に除去
                const persistedDeletedKeys = window.ImageDisplayTombstones?.getDeletedKeys?.(charName) || new Set();
                const deletedKeys = new Set([..._explicitlyDeletedKeys, ...persistedDeletedKeys]);
                const rawExisting = getCurrentImageMapFromCharData(charName) || {};
                const existingMap = {};
                for (const [k, v] of Object.entries(rawExisting)) {
                    if (deletedKeys.has(k)) continue;
                    if (v === null || v === undefined) continue;
                    if (Array.isArray(v) && v.length === 0) continue;
                    if (typeof v === 'string' && v.trim() === '') continue;
                    existingMap[k] = v;
                }
                const imageMap = buildImageMapFromForm(charName, existingMap);

                const explicitDeletes = Array.from(deletedKeys)
                    .filter(k => !(k in imageMap));
                const newDeletedKeys = explicitDeletes.filter(k => !persistedDeletedKeys.has(k));
                if (newDeletedKeys.length > 0) {
                    window.ImageDisplayTombstones?.markDeleted?.(charName, newDeletedKeys);
                }

                if (window.CharStore?.saveCharacterExtension) {
                    window.CharStore.saveCharacterExtension(
                        'image_display_extension',
                        imageMap,
                        { immediate: true, replace: true, unsetKeys: explicitDeletes }
                    );

                    try {
                        const ctx = getSTContext();
                        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
                        if (char?.name === charName && char.data?.extensions) {
                            char.data.extensions.image_display_extension = imageMap;
                        }
                    } catch (e) { /* ignore */ }

                    window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                        detail: { charName, imageMap }
                    }));

                    _explicitlyDeletedKeys.clear();
                }
                if (typeof saveCleanedCharacterExtensions === 'function') {
                    const ctx = getSTContext();
                    const targetChar = ctx?.characters?.[ctx?.characterId] || ctx?.character || null;
                    if (targetChar && targetChar.name === charName) {
                        saveCleanedCharacterExtensions(targetChar, ctx).catch(() => {});
                    }
                }
            } catch (e) {
                console.warn('[STJ Editor] character.json 保存エラー:', e);
            }
        } catch (e) {
            console.warn('[STJ Editor] autoSave error:', e);
        }
    }

    function autoSave(options = {}) {
        const { immediate = false } = options;
        if (_autoSaveTimer) {
            clearTimeout(_autoSaveTimer);
            _autoSaveTimer = null;
        }
        if (immediate) {
            _doAutoSave();
            return;
        }
        _autoSaveTimer = setTimeout(() => {
            _autoSaveTimer = null;
            _doAutoSave();
        }, 400);
    }

    function flushAutoSave() {
        if (_autoSaveTimer) {
            clearTimeout(_autoSaveTimer);
            _autoSaveTimer = null;
            _doAutoSave();
        }
    }

    function saveData(options = {}) {
        const { silent = false } = options;
        const nameEl = document.getElementById('stj_char_name_display');
        const charName = nameEl ? nameEl.textContent : '';
        if (!charName) {
            if (!silent) alert(_t('stj.char_name_missing', 'キャラクター名が設定されていません'));
            return;
        }

        const kwMap = new Map();
        const duplicates = [];
        document.querySelectorAll('#stj_keywords_container .stj-keyword-item').forEach(item => {
            const kw = getCellKeyword(item).trim();
            if (!kw) return;
            if (kwMap.has(kw)) {
                duplicates.push(kw);
            } else {
                kwMap.set(kw, item);
            }
        });
        if (duplicates.length > 0) {
            if (!silent) {
                showKeywordDuplicateWarning(duplicates[0]);
            }
            return;
        }

        const defaultCell = document.querySelector('.stj-special-item:nth-child(1)');
        const thumbnailCell = document.querySelector('.stj-special-item:nth-child(2)');
        const data = {
            charName,
            defaultImages: defaultCell ? getCellImages(defaultCell) : [],
            thumbnailImages: thumbnailCell ? getCellImages(thumbnailCell) : [],
            keywords: []
        };

        document.querySelectorAll('#stj_keywords_container .stj-keyword-item').forEach(item => {
            const kw = getCellKeyword(item).trim();
            const images = getCellImages(item);
            if (kw || images.length > 0) data.keywords.push({ keyword: kw, images });
        });

        if (silent &&
            data.keywords.length === 0 &&
            data.defaultImages.length === 0 &&
            data.thumbnailImages.length === 0 &&
            _editorLoading) {
            return;
        }

        const stjSettings = getExtensionSettings();
        stjSettings[charName] = data;
        persistSettings();
        scheduleUnifiedBundleExport(charName, 800);

        if (!silent) {
            showCustomAlert(_t('stj.save_success', 'データを保存しました'));
        }
    }

    function loadSavedData(charName) {
        if (!charName) return;
        const stjSettings = getExtensionSettings();
        const data = stjSettings[charName];
        if (!data) return;
        try {
            const defaultImages = data.defaultImages
                || (data.defaultImage ? parseImageNames(data.defaultImage) : []);
            const thumbnailImages = data.thumbnailImages
                || (data.thumbnailImage ? parseImageNames(data.thumbnailImage) : []);

            const defaultCell = document.querySelector('.stj-special-item:nth-child(1)');
            if (defaultCell) {
                setCellImages(defaultCell, defaultImages);
                updateCellPreview(defaultCell);
            }
            const thumbnailCell = document.querySelector('.stj-special-item:nth-child(2)');
            if (thumbnailCell) {
                setCellImages(thumbnailCell, thumbnailImages);
                updateCellPreview(thumbnailCell);
            }

            const container = document.getElementById('stj_keywords_container');
            if (!container) return;

            if (!Array.isArray(data.keywords) || data.keywords.length === 0) {
                return;
            }

            container.innerHTML = '';
            data.keywords.forEach((kw, index) => {
                const images = kw.images || (kw.imageName ? parseImageNames(kw.imageName) : []);
                addKeywordRowWithData(container, index, { keyword: kw.keyword, images });
            });
        } catch (e) { console.error('保存データの読み込みに失敗しました', e); }
    }

    function getCellUid(cell) {
        if (!cell) return '';
        const v = cell.getAttribute('data-entry-uid');
        return v !== null && v !== undefined ? String(v).trim() : '';
    }

    function setCellUid(cell, uid) {
        if (!cell) return;
        if (uid !== null && uid !== undefined && String(uid).trim() !== '') {
            cell.setAttribute('data-entry-uid', String(uid).trim());
        } else {
            cell.removeAttribute('data-entry-uid');
        }
    }

    function getEntryUid(entry) {
        if (!entry || typeof entry !== 'object') return '';
        const raw = entry.uid !== undefined && entry.uid !== null ? entry.uid : entry.id;
        return raw !== undefined && raw !== null ? String(raw).trim() : '';
    }

    function getNodeKeyForEntry(entry, fallbackKw = '') {
        const uid = getEntryUid(entry);
        if (uid) return `uid:${uid}`;
        const kw = String(fallbackKw || getEntryKeyword(entry) || '').trim();
        return kw ? `kw:${kw}` : '';
    }

    function getNodeKeyForCell(cell) {
        const uid = getCellUid(cell);
        if (uid) return `uid:${uid}`;
        const kw = getCellKeyword(cell).trim();
        return kw ? `kw:${kw}` : '';
    }

    function addKeywordRowWithData(container, index, data) {
        const newItem = document.createElement('div');
        newItem.className = 'stj-keyword-item';
        const images = data.images || [];
        newItem.setAttribute('data-image-list', JSON.stringify(images));
        
        const kw = String(data.keyword || '').trim();
        newItem.setAttribute('data-keyword', kw);
        
        // ★ 追加: キーワードが空の場合は即座に非表示にする（CSSよりも確実）
        if (!kw) {
            newItem.style.setProperty('display', 'none', 'important');
        }
        
        if (data.uid !== undefined && data.uid !== null && String(data.uid).trim() !== '') {
            newItem.setAttribute('data-entry-uid', String(data.uid).trim());
        }
        newItem.innerHTML = `
            <div class="stj-image-preview" id="stj_preview_${index}" style="position: relative;">
                <div class="stj-preview-text">${_t('stj.preview.placeholder', 'プレビュー')}</div>
            </div>
            <div class="stj-keyword-display"></div>
        `;
        container.appendChild(newItem);
        setCellKeyword(newItem, kw);
        attachKeywordRowListeners(newItem, index);
        setupCellDropTargets(newItem);
        const previewEl = newItem.querySelector('.stj-image-preview');
        if (previewEl) {
            const charName = document.getElementById('stj_char_name_display')?.textContent || '';
            updateImagePreview(previewEl.id, charName, images.join(','));
        }
    }

    function buildSyntaxGuideHtml() {
        return `
            <div class="stj-guide-section">
                <div class="stj-guide-section-title">${_t('stj.syntax.title', '🔧 基本演算子')}</div>
                <ul class="stj-guide-list">
                    <li><code class="stj-op">+</code> <b>${_t('stj.syntax.and', 'AND（全て含む）')}</b><div class="stj-op-ex">${_t('stj.syntax.and_ex', '例：<code>山+川</code> → 「山」と「川」の両方が含まれる時にマッチ')}</div></li>
                    <li><code class="stj-op">,</code> <b>${_t('stj.syntax.or', 'OR（いずれか含む）')}</b><div class="stj-op-ex">${_t('stj.syntax.or_ex', '例：<code>山,川</code> → 「山」または「川」のどちらかが含まれる時にマッチ')}</div></li>
                    <li><code class="stj-op">!</code> <b>${_t('stj.syntax.not', 'NOT（除外）')}</b><div class="stj-op-ex">${_t('stj.syntax.not_ex', '例：<code>!山</code> → 「山」が含まれていない時にのみマッチ')}</div></li>
                    <li><code class="stj-op">( )</code> <b>${_t('stj.syntax.group', 'グループ化（入れ子可能）')}</b><div class="stj-op-ex">${_t('stj.syntax.group_ex', '例：<code>(山+川),谷</code> → 「山と川」または「谷」のいずれかにマッチ')}</div></li>
                </ul>
            </div>
        `;
    }

    function createConfirmDialog() {
        const existing = document.getElementById('stj_confirm_dialog');
        if (existing) existing.remove();
        const dialog = document.createElement('div');
        dialog.id = 'stj_confirm_dialog';
        dialog.innerHTML = `
            <div class="stj-confirm-box">
                <div class="stj-confirm-message">${_t('stj.confirm.delete_msg', '本当に削除しますか？')}</div>
                <div class="stj-confirm-buttons">
                    <button type="button" class="stj-confirm-yes">${_t('stj.confirm.yes', 'はい')}</button>
                    <button type="button" class="stj-confirm-no">${_t('stj.confirm.no', 'いいえ')}</button>
                </div>
            </div>
        `;
        document.body.appendChild(dialog);
        confirmDialogEl = dialog;

        dialog.addEventListener('click', (e) => e.stopPropagation());
        dialog.querySelector('.stj-confirm-yes').addEventListener('click', (e) => {
            e.stopPropagation();
            const cb = pendingDeleteCallback;
            hideDeleteConfirmDialog();
            if (typeof cb === 'function') { try { cb(); } catch (err) { console.error(err); } }
        });
        dialog.querySelector('.stj-confirm-no').addEventListener('click', (e) => {
            e.stopPropagation();
            const cb = pendingCancelCallback;
            hideDeleteConfirmDialog();
            if (typeof cb === 'function') { try { cb(); } catch (err) { console.error(err); } }
        });
    }

    function createMessageDialog() {
        const existing = document.getElementById('stj_message_dialog');
        if (existing) existing.remove();
        const dialog = document.createElement('div');
        dialog.id = 'stj_message_dialog';
        dialog.innerHTML = `
            <div class="stj-message-box">
                <div class="stj-message-text"></div>
            </div>
        `;
        document.body.appendChild(dialog);
        messageDialogEl = dialog;
        dialog.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); });
    }

    function dockModalIntoContainer(modalId, container, options = {}) {
        const { hideCloseButton = false, hideInternalHelp = false, minHeight = '280px' } = options;
        const modal = document.getElementById(modalId);
        if (!modal || !container) return null;

        modal.dataset.stjDocked = '1';
        modal.style.position = 'static';
        modal.style.top = 'auto';
        modal.style.left = 'auto';
        modal.style.transform = 'none';
        modal.style.width = '100%';
        modal.style.height = 'auto';
        modal.style.minHeight = minHeight;
        modal.style.maxWidth = '100%';
        modal.style.maxHeight = 'none';
        modal.style.boxShadow = 'none';
        modal.classList.add('visible');

        if (hideCloseButton) {
            const closeBtn = modal.querySelector('#rpw-close-button, #crl-close-button');
            if (closeBtn) closeBtn.style.display = 'none';
        }

        if (hideInternalHelp) {
            const internalHelp = modal.querySelector('.crl-help-section');
            if (internalHelp) internalHelp.style.display = 'none';
        }

        container.appendChild(modal);
        return modal;
    }
    
    function openWildcardExternalWindow() {
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (!char) return;
        const wcBtn = document.getElementById('stj_cell_wildcard_btn');
        const inlineHost = document.getElementById('stj_cell_wildcard_inline_host');
        if (inlineHost) {
            inlineHost.innerHTML = '';
            inlineHost.style.display = 'none';
        }
        try {
            window.RandomPromptWildcard?.openModal?.();
        } catch (_) { /* ignore */ }
        const rpwModal = document.getElementById('rpw-modal');
        if (!rpwModal) return;
        if (rpwModal.parentElement !== document.body) {
            document.body.appendChild(rpwModal);
        }
        delete rpwModal.dataset.stjDocked;
        rpwModal.dataset.stjExternalWindow = '1';
        rpwModal.classList.add('visible');
        rpwModal.style.setProperty('display', 'block', 'important');
        rpwModal.style.position = 'fixed';
        rpwModal.style.top = '10vh';
        rpwModal.style.left = '26vw';
        rpwModal.style.right = 'auto';
        rpwModal.style.bottom = 'auto';
        rpwModal.style.transform = 'none';
        rpwModal.style.width = '46vw';
        rpwModal.style.minWidth = '46vw';
        rpwModal.style.maxWidth = '46vw';
        rpwModal.style.height = '40vh';
        rpwModal.style.minHeight = '40vh';
        rpwModal.style.maxHeight = '40vh';
        rpwModal.style.zIndex = '26000';
        rpwModal.style.boxShadow = '0 14px 36px rgba(0, 0, 0, 0.75)';

        // ★ Manual Wildcard モーダルを開き、位置・サイズを同期
        try {
            window.RandomPromptWildcard?.openManualModal?.();
        } catch (_) { /* ignore */ }
        
        const manualModal = document.getElementById('rpw-manual-modal');
        if (manualModal && rpwModal) {
            // 通常ウィンドウの矩形を取得
            const rpwRect = rpwModal.getBoundingClientRect();
            
            manualModal.classList.add('visible');
            manualModal.style.setProperty('display', 'flex', 'important');
            manualModal.style.position = 'fixed';
            
            // ★ 位置: 通常ウィンドウの真下（間隔を少し空ける）
            manualModal.style.top = `50vh`;
            manualModal.style.left = `26vw`;
            manualModal.style.right = 'auto';
            manualModal.style.bottom = 'auto';
            manualModal.style.transform = 'none';
            
            // ★ サイズ: 通常ウィンドウと同一の幅、高さも揃える
            manualModal.style.width = `46vw`;
            manualModal.style.height = `40vh`; 
            manualModal.style.minWidth = `46vw`;
            manualModal.style.minHeight = `40vh`;
            
            manualModal.style.zIndex = '26001';
            manualModal.style.boxShadow = '0 14px 36px rgba(0, 0, 0, 0.75)';
            manualModal.style.borderRadius = '8px';
            manualModal.style.border = '2px solid #4a5568';
            manualModal.style.backgroundColor = '#1a202c';
            manualModal.style.flexDirection = 'column';
            manualModal.style.overflow = 'hidden';
            manualModal.style.boxSizing = 'border-box';
        }
        // ★ 追加: タイトルを「（キャラクター名） Wildcard」に更新
        if (typeof updateWildcardPanelCharTitle === 'function') {
            updateWildcardPanelCharTitle(rpwModal, char.name);
        }
        
        const closeBtn = rpwModal.querySelector('#rpw-close-button');
        if (closeBtn) {
            closeBtn.style.display = '';
            if (!closeBtn.dataset.stjExternalCloseBound) {
                closeBtn.dataset.stjExternalCloseBound = '1';
                closeBtn.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    // ★ 両方のモーダルを同時に閉じる
                    closeWildcardExternalWindow();
                });
            }
        }

        if (!rpwModal.dataset.stjOutsideCloseBound) {
            rpwModal.dataset.stjOutsideCloseBound = '1';
            document.addEventListener(
                'pointerdown',
                (event) => {
                    if (!rpwModal.isConnected) return;
                    if (rpwModal.dataset.stjExternalWindow !== '1') return;
                    if (window.getComputedStyle(rpwModal).display === 'none') {
                        return;
                    }
                    
                    // ★ 修正: 通常 Wildcard モーダル内なら OK
                    if (rpwModal.contains(event.target)) {
                        return;
                    }
                    
                    // ★ 修正: Manual Wildcard モーダル内なら OK
                    const manualModal = document.getElementById('rpw-manual-modal');
                    if (manualModal && manualModal.contains(event.target)) {
                        return;
                    }
                    
                    const wcBtn = document.getElementById('stj_cell_wildcard_btn');
                    if (
                        wcBtn &&
                        (wcBtn === event.target || wcBtn.contains(event.target))
                    ) {
                        return;
                    }
                    
                    closeWildcardExternalWindow();
                },
                true
            );
        }
        
        const textarea = rpwModal.querySelector('#rpw-textarea');
        if (textarea) {
            attachWildcardTextareaHandlers(textarea, char);
            restoreWildcardTextareaValue(textarea, char);
            textarea.style.setProperty('display', 'block', 'important');
            if (typeof expandWildcardTextareaHeight === 'function') {
                requestAnimationFrame(() => expandWildcardTextareaHeight(textarea));
            }
        }
    
        if (wcBtn) {
            wcBtn.classList.add('is-open');
        }
    }

    function closeWildcardExternalWindow() {
        const rpwModal = document.getElementById('rpw-modal');
        const wcBtn = document.getElementById('stj_cell_wildcard_btn');
        const inlineHost = document.getElementById('stj_cell_wildcard_inline_host');
        if (wcBtn) {
            wcBtn.classList.remove('is-open');
        }
        if (inlineHost) {
            inlineHost.innerHTML = '';
            inlineHost.style.display = 'none';
        }
        if (!rpwModal) return;
        const textarea = rpwModal.querySelector('#rpw-textarea');
        if (textarea && textarea.dataset.stjUserEdited === '1') {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            textarea.dataset.stjUserEdited = '0';
            syncWildcardMemoryImmediate(char, textarea.value);
            saveWildcardFromTextarea(textarea, char);
        }
        if (typeof resetWildcardTextareaHeight === 'function' && textarea) {
            resetWildcardTextareaHeight(textarea);
        }
        delete rpwModal.dataset.stjDocked;
        delete rpwModal.dataset.stjExternalWindow;
        if (rpwModal.parentElement !== document.body) {
            document.body.appendChild(rpwModal);
        }
        rpwModal.classList.remove('visible');
        rpwModal.style.position = '';
        rpwModal.style.top = '';
        rpwModal.style.left = '';
        rpwModal.style.right = '';
        rpwModal.style.bottom = '';
        rpwModal.style.transform = '';
        rpwModal.style.width = '';
        rpwModal.style.height = '';
        rpwModal.style.minHeight = '';
        rpwModal.style.maxWidth = '';
        rpwModal.style.maxHeight = '';
        rpwModal.style.zIndex = '';
        rpwModal.style.boxShadow = '';
        rpwModal.style.setProperty('display', 'none', 'important');
        
        // ★ 追加: Manual Wildcard モーダルも閉じる
        try {
            window.RandomPromptWildcard?.closeManualModal?.();
        } catch (_) { /* ignore */ }
        const manualModal = document.getElementById('rpw-manual-modal');
        if (manualModal) {
            delete manualModal.dataset.stjExternalWindow;
            if (manualModal.parentElement !== document.body) {
                document.body.appendChild(manualModal);
            }
            manualModal.classList.remove('visible');
            manualModal.style.position = '';
            manualModal.style.top = '';
            manualModal.style.left = '';
            manualModal.style.right = '';
            manualModal.style.bottom = '';
            manualModal.style.transform = '';
            manualModal.style.width = '';
            manualModal.style.height = '';
            manualModal.style.minHeight = '';
            manualModal.style.maxWidth = '';
            manualModal.style.maxHeight = '';
            manualModal.style.zIndex = '';
            manualModal.style.boxShadow = '';
            manualModal.style.setProperty('display', 'none', 'important');
        }
    }
 
    function undockAllWildcardModals() {
        ['rpw-modal', 'crl-modal'].forEach((id) => {
            const modal = document.getElementById(id);
            if (!modal) return;
    
            const wasDocked = modal.dataset.stjDocked === '1';
            delete modal.dataset.stjDocked;
    
            modal.style.position = '';
            modal.style.top = '';
            modal.style.left = '';
            modal.style.right = '';
            modal.style.bottom = '';
            modal.style.transform = '';
            modal.style.width = '';
            modal.style.height = '';
            modal.style.minHeight = '';
            modal.style.maxWidth = '';
            modal.style.maxHeight = '';
            modal.style.boxShadow = '';
            modal.style.overflow = '';
            modal.classList.remove('visible');
    
            const closeBtn = modal.querySelector('#rpw-close-button, #crl-close-button');
            if (closeBtn) closeBtn.style.display = '';
    
            const internalHelp = modal.querySelector('.crl-help-section');
            if (internalHelp) internalHelp.style.display = '';
    
            if (wasDocked && modal.parentElement !== document.body) {
                document.body.appendChild(modal);
            }
    
            // LoRA パネルが閉じている状態で勝手に画面へ露出しないよう非表示化
            if (id === 'crl-modal') {
                const loraBody = document.getElementById('stj_lora_body');
                const loraActive = !!(loraBody && loraBody.classList.contains('stj-active-top-panel') && loraBody.style.display !== 'none');
                if (!loraActive) {
                    modal.style.setProperty('display', 'none', 'important');
                }
            } else {
                modal.style.setProperty('display', 'none', 'important');
            }
        });
    }

    function parseWildcardLines(text) {
        const parsed = {};
        if (typeof text !== 'string' || !text.trim()) return parsed;
    
        text.split(/\r?\n/).forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return;
            const match = trimmed.match(/^\s*([^=]+?)\s*=\s*(.*)\s*$/);
            if (match) {
                const key = match[1].trim();
                const val = match[2].trim();
                if (key && val) parsed[key] = val;
            }
        });
        return parsed;
    }
    
    const BLANK_WILDCARD_KEY = '_blank?';
    const BLANK_WILDCARD_VAL = 'blank';
    
    function stripBlankWildcardDisplay(text) {
        if (typeof text !== 'string') return '';
        const lines = text.split(/\r?\n/).filter(line => {
            const trimmed = line.trim();
            return !/^_blank\?\s*=/.test(trimmed);
        });
        return lines.join('\n').trim();
    }
    
    function sanitizeWildcardObject(obj) {
        const clean = {};
        if (!obj || typeof obj !== 'object') return clean;
        for (const [k, v] of Object.entries(obj)) {
            // "[object Object]" 分解による 0..14 などの数字キーを除外
            if (/^\d+$/.test(String(k).trim())) continue;
            if (String(k).trim() === BLANK_WILDCARD_KEY) continue;
            if (String(k).trim() && v !== undefined && v !== null && String(v).trim() !== '') {
                clean[String(k).trim()] = String(v).trim();
            }
        }
        return clean;
    }
    
    function purgeWildcardFromObjectTree(node, charKeys, nextWildcard) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            node.forEach(item => purgeWildcardFromObjectTree(item, charKeys, nextWildcard));
            return;
        }
        for (const [k, v] of Object.entries(node)) {
            if (k === 'random_prompt_wildcard' && v && typeof v === 'object') {
                node[k] = { ...nextWildcard };
            } else if (charKeys.includes(k) && v && typeof v === 'object') {
                if ('random_prompt_wildcard' in v) {
                    v.random_prompt_wildcard = { ...nextWildcard };
                }
                purgeWildcardFromObjectTree(v, charKeys, nextWildcard);
            } else if (v && typeof v === 'object') {
                purgeWildcardFromObjectTree(v, charKeys, nextWildcard);
            }
        }
    }
    
    function setNativeTextareaValue(textarea, value) {
        if (!textarea) return;
        const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value');
        if (descriptor && typeof descriptor.set === 'function') {
            descriptor.set.call(textarea, value);
        } else {
            textarea.value = value;
        }
    }
    
    function triggerManualEditSaveSequence(textarea, baseText = 'blank') {
        if (!textarea || textarea.dataset.stjAutoTyping === '1') return;
        textarea.dataset.stjAutoTyping = '1';
    
        try {
            textarea.focus({ preventScroll: true });
    
            // 1. ベース文字列（「blank」）をセットして input イベント発火
            setNativeTextareaValue(textarea, baseText);
            textarea.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: baseText,
            }));
    
            // 2. 1文字追加（「blank 」）して input イベント発火
            const plusOne = `${baseText} `;
            setNativeTextareaValue(textarea, plusOne);
            textarea.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: ' ',
            }));
    
            // 3. すぐ1文字削除（「blank」）して deleteContentBackward + change 発火
            setNativeTextareaValue(textarea, baseText);
            textarea.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'deleteContentBackward',
                data: null,
            }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
        } finally {
            delete textarea.dataset.stjAutoTyping;
        }
    }
    
    async function invokeWildcardPluginSave(textarea, latestChar, rawText) {
        const rpw = window.RandomPromptWildcard;
        if (rpw && typeof rpw === 'object') {
            for (const fnName of ['saveWildcards', 'saveWildcardsForCurrentChar', 'save', 'persist']) {
                if (typeof rpw[fnName] === 'function') {
                    try {
                        await rpw[fnName](rawText, latestChar);
                    } catch (e) { /* ignore */ }
                }
            }
        }
    }
    
    function notifyPluginTextareaUpdated(textarea, value) {
        if (!textarea || textarea.dataset.stjAutoTyping === '1') return;
        textarea.dataset.stjAutoTyping = '1';
        try {
            setNativeTextareaValue(textarea, value);
            textarea.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: value,
            }));
            textarea.dispatchEvent(new Event('change', { bubbles: true }));
        } finally {
            delete textarea.dataset.stjAutoTyping;
        }
    }
    
    function parseWildcardLinesSafe(rawText) {
        let parsed = {};
        try {
            if (typeof parseWildcardLines === 'function') {
                const res = parseWildcardLines(rawText);
                if (res && typeof res === 'object' && !Array.isArray(res)) {
                    parsed = sanitizeWildcardObject(res);
                }
            }
        } catch (e) { /* ignore */ }
    
        if (Object.keys(parsed).length === 0 && typeof rawText === 'string') {
            const fallback = {};
            for (const line of rawText.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
                const eqIdx = trimmed.indexOf('=');
                if (eqIdx > 0) {
                    const key = trimmed.slice(0, eqIdx).trim();
                    const val = trimmed.slice(eqIdx + 1).trim();
                    if (key && !/^\d+$/.test(key) && key !== 'rawText' && key !== 'wildcards') {
                        fallback[key] = val;
                    }
                }
            }
            parsed = fallback;
        }
        return parsed;
    }
    
    async function saveWildcardFromTextarea(textarea, char) {
        const latestCtx = getSTContext();
        const latestChar = latestCtx?.characters?.[latestCtx?.characterId] || latestCtx?.character || char;
        if (!latestChar) return;
    
        let rawText = typeof textarea?.value === 'string' ? textarea.value : '';
    
        // 1. 空欄のときだけ 'blank' を自動挿入し、手動操作シーケンスで本体保存を起動
        if (rawText.trim().length === 0) {
            rawText = 'blank';
            if (textarea) {
                triggerManualEditSaveSequence(textarea, 'blank');
                await new Promise((resolve) => setTimeout(resolve, 200));
                const afterVal = typeof textarea.value === 'string' ? textarea.value : '';
                if (afterVal.trim().length > 0) {
                    rawText = afterVal;
                }
            }
        } else if (textarea) {
            // 2. 通常入力の確定時も、本体側リスナーへ最新のテキストを通知して本体の保存タイマーを起動
            notifyPluginTextareaUpdated(textarea, rawText);
            await new Promise((resolve) => setTimeout(resolve, 150));
        }
    
        const isPlainBlank = rawText.trim() === 'blank';
        const parsed = isPlainBlank ? {} : parseWildcardLinesSafe(rawText);
    
        // random_prompt_wildcard.js 本体が再起動時に復元する構造と一致させる
        const extensionPayload = isPlainBlank
            ? { rawText: 'blank', wildcards: {} }
            : {
                rawText,
                wildcards: { ...parsed },
                ...parsed,
            };
    
        if (!latestChar.data) latestChar.data = {};
        if (!latestChar.data.extensions) latestChar.data.extensions = {};
        latestChar.data.extensions.random_prompt_wildcard = { ...extensionPayload };
    
        if (latestChar.extensions && typeof latestChar.extensions === 'object') {
            latestChar.extensions.random_prompt_wildcard = { ...extensionPayload };
        }
    
        const charKeys = [
            latestChar.name,
            latestChar.avatar,
            latestChar.avatar?.replace(/\.[^.]+$/, ''),
        ].filter(Boolean);
    
        if (latestCtx?.extensionSettings?.lorebook_expansion) {
            purgeWildcardFromObjectTree(latestCtx.extensionSettings.lorebook_expansion, charKeys, extensionPayload);
        }
    
        const stjSettings = getExtensionSettings();
        if (!stjSettings._wildcardRawByChar || typeof stjSettings._wildcardRawByChar !== 'object') {
            stjSettings._wildcardRawByChar = {};
        }
        for (const ck of charKeys) {
            stjSettings._wildcardRawByChar[ck] = rawText;
        }
    
        await invokeWildcardPluginSave(textarea, latestChar, rawText);
    
        // プラグイン側処理のあと、メモリと CharStore の両方を最新ペイロードで確定
        latestChar.data.extensions.random_prompt_wildcard = { ...extensionPayload };
        if (latestChar.extensions && typeof latestChar.extensions === 'object') {
            latestChar.extensions.random_prompt_wildcard = { ...extensionPayload };
        }
    
        if (window.CharStore?.saveCharacterExtension) {
            await window.CharStore.saveCharacterExtension(
                'random_prompt_wildcard',
                { ...extensionPayload },
                { immediate: true, replace: true }
            );
        }
        if (typeof window.CharStore?.flushCharacterExtension === 'function') {
            await window.CharStore.flushCharacterExtension('random_prompt_wildcard');
        }
        if (typeof window.CharStore?.flushAll === 'function') {
            await window.CharStore.flushAll();
        }
    
        try {
            if (typeof window.saveCharacterDebounced === 'function') {
                await window.saveCharacterDebounced();
            } else if (typeof latestCtx?.saveCharacterDebounced === 'function') {
                await latestCtx.saveCharacterDebounced();
            }
        } catch (e) { /* ignore */ }
    
        persistSettings();
        try { await latestCtx?.saveSettingsDebounced?.(); } catch (e) { /* ignore */ }
        try { await saveCleanedCharacterExtensions(latestChar, latestCtx); } catch (e) { /* ignore */ }
    }

    function isStaleLorebookExpansionKey(key, worldName) {
        if (typeof key !== 'string') return false;
        if (/(?:^|\u001f)new_\d+$/.test(key)) return true;

        const sepIdx = key.indexOf('\u001f');
        if (sepIdx > 0) {
            const keyWorld = key.slice(0, sepIdx);
            const uid = key.slice(sepIdx + 1);
            const targetWorld = worldName || keyWorld;
            const deletedMap = typeof _stjDeletedRecords !== 'undefined'
                ? _stjDeletedRecords.get(targetWorld)
                : null;
            if (deletedMap && deletedMap.has(String(uid))) {
                return true;
            }
        }
        return false;
    }

    function stripStaleLorebookExpansionKeys(obj, worldName = '') {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
        for (const k of Object.keys(obj)) {
            if (isStaleLorebookExpansionKey(k, worldName)) {
                delete obj[k];
            }
        }
    }

    async function saveCleanedCharacterExtensions(char, ctx) {
        const latestCtx = ctx || getSTContext();
        const latestChar =
            latestCtx?.characters?.[latestCtx?.characterId] ||
            latestCtx?.character ||
            char;
        if (!latestChar || typeof latestChar !== 'object') return;

        if (!latestChar.data || typeof latestChar.data !== 'object') latestChar.data = {};
        if (!latestChar.data.extensions || typeof latestChar.data.extensions !== 'object') {
            latestChar.data.extensions = {};
        }

        const charKeys = [
            latestChar.name,
            latestChar.avatar,
            latestChar.avatar?.replace(/\.[^.]+$/, ''),
        ].filter(Boolean);

        const currentWildcard = latestChar.data.extensions.random_prompt_wildcard;
        const cleanWildcard = (currentWildcard && typeof currentWildcard === 'object')
            ? (() => {
                const rawText = typeof currentWildcard.rawText === 'string'
                    ? currentWildcard.rawText
                    : serializeWildcardForTextarea(latestChar, getExtensionSettings()._wildcardRawByChar);
                const isPlainBlank = String(rawText || '').trim() === 'blank';
                const parsed = isPlainBlank ? {} : parseWildcardLinesSafe(rawText || '');
                return isPlainBlank
                    ? { rawText: 'blank', wildcards: {} }
                    : { rawText: rawText || '', wildcards: { ...parsed }, ...parsed };
            })()
            : { rawText: 'blank', wildcards: {} };

        latestChar.data.extensions.random_prompt_wildcard = { ...cleanWildcard };
        if (latestChar.extensions && typeof latestChar.extensions === 'object') {
            latestChar.extensions.random_prompt_wildcard = { ...cleanWildcard };
        }

        if (latestCtx?.extensionSettings?.lorebook_expansion && typeof purgeWildcardFromObjectTree === 'function') {
            purgeWildcardFromObjectTree(latestCtx.extensionSettings.lorebook_expansion, charKeys, cleanWildcard);
        }

        const extImg = latestChar.data.extensions.image_display_extension;
        if (extImg && typeof extImg === 'object') {
            const cleanedImg = {};
            for (const [k, v] of Object.entries(extImg)) {
                if (!k || v === null || v === undefined) continue;
                cleanedImg[k] = v;
            }
            latestChar.data.extensions.image_display_extension = cleanedImg;
        }

        const activeWorld = typeof getCharacterWorldInfoName === 'function'
            ? (getCharacterWorldInfoName() || '')
            : '';
        for (const extRoot of [latestChar.data.extensions, latestChar.extensions]) {
            if (!extRoot || typeof extRoot !== 'object') continue;
            if (extRoot.lorebook_expansion && typeof extRoot.lorebook_expansion === 'object') {
                stripStaleLorebookExpansionKeys(extRoot.lorebook_expansion, activeWorld);
            }
        }

        const cleanLex = latestChar.data.extensions.lorebook_expansion;
        if (cleanLex && typeof cleanLex === 'object' && window.CharStore?.saveCharacterExtension) {
            await window.CharStore.saveCharacterExtension(
                'lorebook_expansion',
                { ...cleanLex },
                { immediate: true, replace: true }
            );
        }

        if (window.CharStore?.saveCharacterExtension) {
            await window.CharStore.saveCharacterExtension(
                'random_prompt_wildcard',
                { ...cleanWildcard },
                { immediate: true, replace: true }
            );
        }

        try {
            if (typeof window.saveCharacterDebounced === 'function') {
                await window.saveCharacterDebounced();
            } else if (typeof latestCtx?.saveCharacterDebounced === 'function') {
                await latestCtx.saveCharacterDebounced();
            }
        } catch (e) { /* ignore */ }

        persistSettings();
        try { await latestCtx?.saveSettingsDebounced?.(); } catch (e) { /* ignore */ }
    }

    function buildCleanExportCharacter(char) {
        if (!char || typeof char !== 'object') return null;
        const cloned = JSON.parse(JSON.stringify(char));
        if (!cloned.data || typeof cloned.data !== 'object') cloned.data = {};
        if (!cloned.data.extensions || typeof cloned.data.extensions !== 'object') {
            cloned.data.extensions = {};
        }

        const rawWc = cloned.data.extensions.random_prompt_wildcard;
        if (rawWc && typeof rawWc === 'object') {
            const isPlainBlank = String(rawWc.rawText || '').trim() === 'blank';
            const parsed = isPlainBlank
                ? {}
                : sanitizeWildcardObject(
                    rawWc.wildcards && typeof rawWc.wildcards === 'object'
                        ? rawWc.wildcards
                        : rawWc
                );
            cloned.data.extensions.random_prompt_wildcard = isPlainBlank
                ? { rawText: 'blank', wildcards: {} }
                : {
                    rawText: typeof rawWc.rawText === 'string' ? rawWc.rawText : '',
                    wildcards: { ...parsed },
                    ...parsed,
                };
        }

        const rawImgExt = cloned.data.extensions.image_display_extension;
        if (rawImgExt && typeof rawImgExt === 'object') {
            const cleanImgExt = {};
            for (const [k, v] of Object.entries(rawImgExt)) {
                if (!k || v === null || v === undefined) continue;
                cleanImgExt[k] = v;
            }
            cloned.data.extensions.image_display_extension = cleanImgExt;
        }

        return cloned;
    }    
    function serializeWildcardForTextarea(char, rawCache) {
        const charKeys = [
            char?.name,
            char?.avatar,
            char?.avatar?.replace(/\.[^.]+$/, ''),
        ].filter(Boolean);
    
        if (rawCache && typeof rawCache === 'object') {
            for (const ck of charKeys) {
                if (typeof rawCache[ck] === 'string' && rawCache[ck].length > 0) {
                    return rawCache[ck];
                }
            }
        }
    
        const ext = char?.data?.extensions?.random_prompt_wildcard;
        if (!ext || typeof ext !== 'object') return '';
    
        const lines = [];
        for (const [k, v] of Object.entries(ext)) {
            if (k === 'rawText' || k === 'wildcards' || /^\d+$/.test(String(k).trim())) continue;
            if (v !== undefined && v !== null) {
                lines.push(`${k} = ${v}`);
            }
        }
        return lines.join('\n');
    }
    
    function syncWildcardMemoryImmediate(char, rawText) {
        if (!char) return;
        const trimmed = typeof rawText === 'string' ? rawText : '';
        const effectiveText = trimmed.trim().length === 0 ? 'blank' : trimmed;
        const isPlainBlank = effectiveText.trim() === 'blank';
        const parsed = isPlainBlank ? {} : sanitizeWildcardObject(parseWildcardLines(effectiveText));
    
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        char.data.extensions.random_prompt_wildcard = { ...parsed };
    
        if (char.extensions && typeof char.extensions === 'object') {
            char.extensions.random_prompt_wildcard = { ...parsed };
        }
    
        const stjSettings = getExtensionSettings();
        if (stjSettings._wildcardRawByChar && typeof stjSettings._wildcardRawByChar === 'object') {
            const charKeys = [char.name, char.avatar, char.avatar?.replace(/\.[^.]+$/, '')].filter(Boolean);
            for (const ck of charKeys) {
                stjSettings._wildcardRawByChar[ck] = effectiveText;
            }
        }
        return effectiveText;
    }

    function getActiveWildcardCharName() {
        const fromDisplay = document.getElementById('stj_char_name_display')?.textContent?.trim();
        if (fromDisplay) return fromDisplay;
    
        const fromDom = detectCharacterNameFromDOM();
        if (fromDom && String(fromDom).trim()) return String(fromDom).trim();
    
        return _t('stj.wildcard.default_char', 'キャラクター');
    }
    
    function renderWildcardPanel() {
        const body = document.getElementById('stj_wildcard_body');
        if (!body) return;
    
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (!char) {
            body.innerHTML = `<div style="color:#feb2b2;padding:8px;">${_t('stj.wildcard.no_char', 'キャラクターが選択されていません')}</div>`;
            return;
        }
    
        const stjSettings = getExtensionSettings();
        body.innerHTML = '';
    
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;flex-direction:column;gap:8px;width:100%;';
    
        const host = document.createElement('div');
        host.id = 'stj_wildcard_dock_host';
        host.style.cssText = 'width:100%;';
        wrap.appendChild(host);
        body.appendChild(wrap);
    
        try {
            window.RandomPromptWildcard?.openModal?.();
        } catch (_) { /* ignore */ }
    
        const modal = dockModalIntoContainer('rpw-modal', host, {
            hideCloseButton: true,
            minHeight: '220px',
        });
    
        if (!modal) {
            host.innerHTML = `<div style="color:#feb2b2;padding:8px;">${_t('stj.wildcard.no_panel', 'Wildcard パネル（#rpw-modal）が見つかりません')}</div>`;
            return;
        }
    
        if (typeof updateWildcardPanelCharTitle === 'function') {
            updateWildcardPanelCharTitle(modal, char.name);
        }
    
        const textarea = modal.querySelector('#rpw-textarea');
        if (textarea) {
            if (typeof attachWildcardTextareaHandlers === 'function') {
                attachWildcardTextareaHandlers(textarea, char);
            }
            if (typeof restoreWildcardTextareaValue === 'function') {
                restoreWildcardTextareaValue(textarea, char);
            } else {
                const existingText = serializeWildcardForTextarea(char, stjSettings._wildcardRawByChar);
                if (existingText) {
                    setNativeTextareaValue(textarea, existingText);
                }
            }
        }
    
        // 外部のオートタイピング／入力補完で上書きされた場合の再同期（ユーザー編集後は上書きしない）
        const observer = new MutationObserver(() => {
            if (!textarea || textarea.dataset.stjAutoTyping === '1' || textarea.dataset.stjInitializing === '1') return;
            if (textarea.dataset.stjUserEdited === '1') return;
            const latestChar = getSTContext()?.characters?.[getSTContext()?.characterId] || char;
            const latestSettings = getExtensionSettings();
            const latestText = serializeWildcardForTextarea(latestChar, latestSettings._wildcardRawByChar);
            if (latestText && textarea.value !== latestText) {
                textarea.dataset.stjInitializing = '1';
                try {
                    setNativeTextareaValue(textarea, latestText);
                } finally {
                    setTimeout(() => {
                        delete textarea.dataset.stjInitializing;
                    }, 0);
                }
            }
        });
    
        if (textarea) {
            observer.observe(textarea, { attributes: true, attributeFilter: ['value'] });
            setTimeout(() => observer.disconnect(), 5000);
        }
    }

    function updateWildcardPanelCharTitle(modal, charName) {
        const activeChar = (charName && String(charName).trim()) || getActiveWildcardCharName();
        const titleText = `${activeChar} Wildcard`;
    
        // #rpw-modal 内に既存のタイトル要素があれば更新
        const headerTitleEl = modal?.querySelector?.(
            '.rpw-header-title, .rpw-title, .rpw-header h2, .rpw-header h3, .rpw-header span'
        );
        if (headerTitleEl) {
            headerTitleEl.textContent = titleText;
            return;
        }
    
        // 見つからない場合は #rpw-modal 先頭または #stj_wildcard_body 上部に表示バーを作成・更新
        const host = modal || document.getElementById('stj_wildcard_body');
        if (!host) return;
    
        let titleBar = host.querySelector('#stj_wildcard_char_title');
        if (!titleBar) {
            titleBar = document.createElement('div');
            titleBar.id = 'stj_wildcard_char_title';
            titleBar.style.cssText = [
                'padding: 6px 12px',
                'margin-bottom: 6px',
                'font-weight: bold',
                'font-size: calc(var(--exp-scale, 1) * 14px)',
                'color: #fff',
                'background: #700',
                'border-radius: 4px',
            ].join(';');
            host.insertBefore(titleBar, host.firstChild);
        }
        titleBar.textContent = titleText;
    }
    
    async function enforceCleanEmptyWildcard(textarea, char) {
        const ctx = getSTContext();
        const targetChar = ctx?.characters?.[ctx?.characterId] || ctx?.character || char;
        if (!targetChar) return;
    
        const rawText = textarea?.value ?? '';
        if (rawText.trim().length > 0) return;
    
        if (!targetChar.data) targetChar.data = {};
        if (!targetChar.data.extensions) targetChar.data.extensions = {};
        targetChar.data.extensions.random_prompt_wildcard = {};
    
        const stjSettings = getExtensionSettings();
        if (stjSettings._wildcardRawByChar && typeof stjSettings._wildcardRawByChar === 'object') {
            stjSettings._wildcardRawByChar[targetChar.name] = '';
        }
    
        if (window.CharStore?.saveCharacterExtension) {
            await window.CharStore.saveCharacterExtension(
                'random_prompt_wildcard',
                {},
                { immediate: true, replace: true }
            );
        }
        if (typeof window.CharStore?.flushCharacterExtension === 'function') {
            await window.CharStore.flushCharacterExtension('random_prompt_wildcard');
        }
        if (typeof window.CharStore?.flushAll === 'function') {
            await window.CharStore.flushAll();
        }
    }
    
    function applyLoraModalHeightLimit(modal) {
        if (!modal) return;
        modal.dataset.stjDocked = '1';
        modal.style.position = 'static';
        modal.style.top = 'auto';
        modal.style.left = 'auto';
        modal.style.transform = 'none';
        modal.style.width = '100%';
        modal.style.height = 'auto';
        modal.style.minHeight = '320px';
        modal.style.maxWidth = '100%';
        modal.style.maxHeight = '80vh';
        modal.style.boxShadow = 'none';
        modal.style.overflow = 'hidden';
    
        const listEl = modal.querySelector('#crl-lora-list');
        if (listEl) {
            listEl.style.maxHeight = '45vh';
            listEl.style.overflowY = 'auto';
        }
    }
    
    function openSimpleLoraHelpModal() {
        let miniModal = document.getElementById('stj_crl_mini_help_modal');
        if (!miniModal) {
            miniModal = document.createElement('div');
            miniModal.id = 'stj_crl_mini_help_modal';
            miniModal.style.cssText = [
                'position:fixed', 'top:50%', 'left:50%', 'transform:translate(-50%,-50%)',
                'width:50vh', 'height:80vh',
                'max-width:calc(100vw - 32px)', 'max-height:90vh',
                'background:#1a202c', 'color:#e2e8f0', 'border:2px solid #eee',
                'border-radius:8px', 'z-index:26000', 'display:none',
                'flex-direction:column', 'overflow:hidden', 'box-shadow:0 12px 32px rgba(0,0,0,0.8)'
            ].join(';');
    
            miniModal.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:#2d3748;border-bottom:1px solid #4a5568;flex:0 0 auto;">
                    <span style="font-weight:bold;font-size:15px;color:#d6bcfa;">推奨 LoRA ヘルプ（詳細）</span>
                    <button type="button" id="stj_crl_mini_help_close" style="background:#e53e3e;color:#fff;border:none;border-radius:4px;width:30px;height:30px;cursor:pointer;font-weight:bold;">✕</button>
                </div>
                <div style="padding:16px 20px;overflow-y:auto;flex:1 1 auto;font-size:13px;line-height:1.7;">
                    <div style="margin-bottom:14px;padding:10px 14px;background:#2d3748;border-left:4px solid #9f7aea;border-radius:4px;">
                        <h4 style="margin:0 0 6px;color:#d6bcfa;">📖 LoRAとは</h4>
                        <p style="margin:0;">ベースモデルの画風やキャラクターを追加学習するための軽量ファイルです。モデル本体を変えずに特定のスタイルやキャラ特徴を再現できます。</p>
                    </div>
                    <div style="margin-bottom:14px;padding:10px 14px;background:#2d3748;border-left:4px solid #9f7aea;border-radius:4px;">
                        <h4 style="margin:0 0 6px;color:#d6bcfa;">📦 LoRAファイルの配置先</h4>
                        <ul style="margin:4px 0 8px;padding-left:20px;">
                            <li><strong>ComfyUI ローカル:</strong> <code>ComfyUI/models/loras/</code></li>
                            <li><strong>Colab + Google Drive:</strong> <code>MyDrive/ComfyUI/models/loras/</code></li>
                            <li><strong>SillyTavern SD拡張:</strong> <code>data/default-user/extensions/sd/models/lora/</code></li>
                        </ul>
                        <p style="margin:0;color:#fbd38d;">⚠️ ファイル名は拡張子を含め完全一致が必要です。</p>
                    </div>
                    <div style="margin-bottom:14px;padding:10px 14px;background:#2d3748;border-left:4px solid #9f7aea;border-radius:4px;">
                        <h4 style="margin:0 0 6px;color:#d6bcfa;">✍️ プロンプト記述とトリガーワード</h4>
                        <pre style="margin:6px 0;padding:8px 12px;background:#0d1117;color:#aed581;border-radius:4px;overflow-x:auto;">&lt;lora:ファイル名:強度&gt;, トリガーワード, 1girl</pre>
                        <p style="margin:0;">例: <code>&lt;lora:myCharacterLora.safetensors:0.8&gt;, myStyle, 1girl</code></p>
                    </div>
                    <div style="margin-bottom:14px;padding:10px 14px;background:#2d3748;border-left:4px solid #9f7aea;border-radius:4px;">
                        <h4 style="margin:0 0 6px;color:#d6bcfa;">💡 強度の目安・互換性・複数併用</h4>
                        <ul style="margin:4px 0 0;padding-left:20px;">
                            <li><strong>0.3〜0.5:</strong> 控えめ（ベースモデルの画風を優先）</li>
                            <li><strong>0.6〜0.8:</strong> 標準（バランス重視）</li>
                            <li><strong>0.9〜1.0:</strong> 強め（LoRAの特徴を強調）</li>
                            <li><strong>注意点:</strong> 1.0 超や複数併用時の合計 1.5 超は画質劣化の原因になります。SDXL ベースには SDXL/Pony/Illustrious 系 LoRA を使用してください。</li>
                        </ul>
                    </div>
                    <div style="padding:10px 14px;background:#2d3748;border-left:4px solid #9f7aea;border-radius:4px;">
                        <h4 style="margin:0 0 6px;color:#d6bcfa;">🧪 動作確認のポイント</h4>
                        <ul style="margin:4px 0 0;padding-left:20px;">
                            <li>ComfyUI サーバーログに <code>detected lora tag</code> や <code>patches attached</code> が出ているか確認します。</li>
                            <li>LoRA 有効時と無効時で生成結果を比較し、意図した変化が出ているか確かめます。</li>
                        </ul>
                    </div>
                </div>
            `;
            document.body.appendChild(miniModal);
    
            miniModal.querySelector('#stj_crl_mini_help_close')?.addEventListener('click', () => {
                miniModal.style.display = 'none';
            });
        }
    
        miniModal.style.display = 'flex';
    }
    
    function attachLoraHelpButton(loraModal) {
        if (!loraModal) return;
        const headerLeft = loraModal.querySelector('.rpw-header-left');
        if (!headerLeft || headerLeft.querySelector('#stj_crl_help_button')) return;
    
        const helpBtn = document.createElement('button');
        helpBtn.type = 'button';
        helpBtn.id = 'stj_crl_help_button';
        helpBtn.textContent = 'ヘルプ';
        helpBtn.title = '簡易ヘルプを表示';
        helpBtn.className = 'menu_button';
        helpBtn.style.cssText = 'width: 7vw;';
        helpBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSimpleLoraHelpModal();
        });
    
        headerLeft.appendChild(helpBtn);
    }

    function closeLoraPanelIfOpen() {
        const loraBody = document.getElementById('stj_lora_body');
        const loraToggle = document.getElementById('stj_lora_toggle');
        const crlModal = document.getElementById('crl-modal');
    
        if (loraBody) {
            loraBody.classList.remove('stj-active-top-panel');
            loraBody.style.display = 'none';
        }
        if (loraToggle) {
            loraToggle.classList.remove('is-open');
            const baseText = (loraToggle.textContent || 'LoRA').replace(/\s*[▼▲]$/, '').trim() || 'LoRA';
            loraToggle.textContent = `${baseText} ▼`;
        }
        if (crlModal) {
            crlModal.classList.remove('visible');
            crlModal.style.setProperty('display', 'none', 'important');
        }
    }
    
    function renderLoraPanel(containerId = 'stj_lora_body', helpContainerId = 'stj_lora_help_body') {
        const body = document.getElementById(containerId);
        if (!body) return;
        body.innerHTML = '';
    
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (!char) {
            body.innerHTML = '<div style="color:#a0aec0; padding:20px; text-align:center;">キャラクターが選択されていません</div>';
            return;
        }
    
        window.CharacterRecommendedLora?.openModal?.();
        const modal = dockModalIntoContainer('crl-modal', body, {
            hideCloseButton: true,
            hideInternalHelp: true,
            minHeight: '320px',
        });
        if (modal) {
            modal.style.setProperty('display', 'block', 'important');
            modal.classList.add('visible');
        }
    
        if (!modal) {
            body.innerHTML = '<div style="color:#a0aec0; padding:20px; text-align:center;">推奨 LoRA モーダルが見つかりません</div>';
            return;
        }
    
        applyLoraModalHeightLimit(modal);
        attachLoraHelpButton(modal);
    
        const jsonHelpEl = document.getElementById(helpContainerId);
        const internalHelp = modal.querySelector('.crl-help-section');
        if (jsonHelpEl && internalHelp && !jsonHelpEl.innerHTML.trim()) {
            jsonHelpEl.innerHTML = internalHelp.innerHTML;
        }
    }

    function syncStandaloneContainerTopState() {
        const modalEl = document.getElementById('stj_export_modal');
        const standaloneBody = document.getElementById('stj_standalone_body');
        if (!modalEl) return;
    
        const hasStandaloneCell = !!(
            standaloneBody &&
            standaloneBody.querySelector('.stj-standalone-cell-item')
        );
    
        modalEl.setAttribute('data-stj-has-standalone', hasStandaloneCell ? '1' : '0');
        const container = document.getElementById('stj_keywords_container');
        scheduleTreeHorizontalScrollbarUpdate(container);
    }
    
    if (!window.__stjStandaloneTopWatcherInstalled) {
        window.__stjStandaloneTopWatcherInstalled = true;
    
        const observeStandalone = () => {
            const standaloneBody = document.getElementById('stj_standalone_body');
            if (!standaloneBody) {
                setTimeout(observeStandalone, 200);
                return;
            }
            syncStandaloneContainerTopState();
    
            const observer = new MutationObserver(() => {
                syncStandaloneContainerTopState();
            });
            observer.observe(standaloneBody, {
                childList: true,
                subtree: true,
            });
        };
    
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', observeStandalone, { once: true });
        } else {
            observeStandalone();
        }
    }
    
    function createExportModal() {
        const existingModal = document.getElementById('stj_export_modal');
        if (existingModal) existingModal.remove();

        const modal = document.createElement('div');
        modal.id = 'stj_export_modal';
        modal.style.display = 'none';
        modal.style.position = 'fixed';
        modal.style.zIndex = '10001';
        modal.innerHTML = `
            <div id="stj_top_header_bar" class="stj-top-header-bar">
                <button type="button" id="stj_special_toggle" class="stj-test-toggle">${_t('stj.special.toggle_label', 'デフォルト＆サムネ')} ▼</button>
                <button type="button" id="stj_lora_toggle" class="stj-test-toggle">LoRA</button>
                <button type="button" id="stj_test_toggle" class="stj-test-toggle">${_t('stj.header.title', 'キーワードテスト')}</button>
            </div>
            <div id="stj_special_body" class="stj-horizontal-panel-body" style="display: none;"></div>
            <div id="stj_lora_body" class="stj-horizontal-panel-body" style="display: none;">
                <!-- 推奨LoRA選択UIをここに移動、あるいは新規構築 -->
                <div class="stj-panel-placeholder" style="color:#a0aec0; padding:8px;">LoRA パネル</div>
            </div>
            <div id="stj_test_body" style="display: none;">

                <div class="stj-test-header">
                    <strong id="stj_char_name_display"></strong>
                </div>
                <div class="stj-syntax-guide" id="stj_syntax_guide">${buildSyntaxGuideHtml()}</div>
                <textarea id="stj_test_input" placeholder="${_t('stj.header.test_placeholder', '試しに文章を入力してください（例：笑顔で挨拶する）...')}"></textarea>
                <div id="stj_test_result">${_t('stj.test.result_prefix', '判定結果')}: <span style="color: #aaa; font-weight: normal;">${_t('stj.test.empty_hint', '文章を入力するとヒットするキーワードが表示されます')}</span></div>
            </div>
            <div id="stj_test_section">
                <div id="stj_standalone_body" class="stj-horizontal-panel-body" style="display: flex;"></div>
            </div>

            <div class="stj-top-section">
                <div class="stj-special-container">
                    <div class="stj-special-item" data-image-list='[]'>
                        <div class="stj-special-label">${_t('stj.special.default_label', 'デフォルト表示')}</div>
                        <div class="stj-special-preview">
                            <div class="stj-image-preview" id="stj_preview_default" style="position: relative;">
                                <div class="stj-preview-text">${_t('stj.preview.default_placeholder', 'デフォルトメディアプレビュー')}</div>
                            </div>
                        </div>
                    </div>
                    <div class="stj-special-item" data-image-list='[]'>
                        <div class="stj-special-label">${_t('stj.special.thumbnail_label', 'サムネイル表示')}</div>
                        <div class="stj-special-preview">
                            <div class="stj-image-preview" id="stj_preview_thumbnail" style="position: relative;">
                                <div class="stj-preview-text">${_t('stj.preview.thumbnail_placeholder', 'サムネイルプレビュー')}</div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="stj-info-panel">
                    <div class="stj-info-note">${_t('stj.info.click_hint', '※セルをクリックすると編集ウインドウが開きます')}</div>
                    <div class="stj-info-guide">
                        <h4>${_t('stj.info.title', '📖 操作方法')}</h4>
                        <ul class="stj-guide-ops">
                            <li>${_t('stj.info.op_click', '<b>セルをクリック</b>：編集ウインドウが開きます')}</li>
                            <li>${_t('stj.info.op_drag_gallery', '<b>ギャラリーからドラッグ&ドロップ</b>：画像を追加できます')}</li>
                            <li>${_t('stj.info.op_drag_cell', '<b>セルをドラッグ</b>：セルの位置を入れ替えられます')}</li>
                            <li>${_t('stj.info.op_hover_remove', '<b>編集ウインドウでホバー</b>：各マスに ❌ ボタン → 登録解除')}</li>
                            <li>${_t('stj.info.op_bulk_delete', '<b>一括削除</b>：複数のセルをまとめて削除')}</li>
                            <li>${_t('stj.info.op_add_cell', '<b>セル追加</b>：新しいセルを追加')}</li>
                        </ul>
                    </div>
                </div>
            </div>
            <div id="stj_keywords_container" class="stj-grid-container">
                <div class="stj-keyword-item" data-image-list='[]' data-keyword='' style="display: none !important;">
                    <div class="stj-image-preview" id="stj_preview_0" style="position: collapse !important;">
                        <div class="stj-preview-text">${_t('stj.preview.placeholder', 'プレビュー')}</div>
                    </div>
                    <div class="stj-keyword-display"></div>
                </div>
            </div>
            <div class="stj-button-group">
                <div class="stj-button-group-main">
                    <button id="stj_cancel_export">${_t('stj.button.close', '終了')}</button>
                    <button id="stj_add_keyword" title="${_t('stj.button.new_entry_title', '新しいエントリを追加します')}">${_t('stj.button.new_entry', '新規')}</button>
                    <button id="stj_update_tree" title="${_t('stj.button.update_tree_title', 'JSONツリーのみを再読み込みします')}">${_t('stj.button.update', '更新')}</button>
                </div>
            </div>
        `;

        if (!document.getElementById('stj-test-section-style')) {
            const s = document.createElement('style');
            s.id = 'stj-test-section-style';
            s.textContent = `
                #stj_export_modal #stj_test_section .stj-test-header,
                #stj_export_modal #stj_test_section .stj-syntax-guide {
                    position: static !important;
                    top: auto !important;
                }
                #stj_export_modal #stj_test_section {
                    position: fixed !important;
                    top: calc(var(--exp-scale, 1) * 42px) !important;
                    left: auto !important;
                    right: 0 !important;
                    width: 70.5vw !important;
                    min-width: calc(var(--exp-scale, 1) * 500px) !important;
                    z-index: 100 !important;
                    background: #333;
                    border: 1px solid #eee;
                    padding: calc(var(--exp-scale, 1) * 4px) calc(var(--exp-scale, 1) * 9px);
                    margin: 0 !important;
                    box-sizing: border-box;
                    box-shadow: none;
                }
                #stj_export_modal {
                    --stj-fixed-top-offset: calc(var(--exp-scale, 1) * 215px);
                    display: none;
                    position: fixed;
                    top: 0;
                    left: auto;
                    right: 0;
                    width: 70.5vw;
                    min-width: calc(var(--exp-scale, 1) * 500px);
                    height: 100vh;
                    background-color: #333;
                    border: 1px solid #eee;
                    border-radius: calc(var(--exp-scale, 1) * 8px);
                    padding: 0;
                    box-shadow: 0 calc(var(--exp-scale, 1) * 4px) calc(var(--exp-scale, 1) * 6px) rgba(0, 0, 0, 0.1);
                    z-index: 10001;
                    overflow: hidden;
                    box-sizing: border-box;
                }
                .stj-button-group {
                    position: fixed;
                    left: 29.51vw;
                    right: 0;
                    bottom: 0.7vh;
                    width: fit-content;
                    min-width: calc(var(--exp-scale, 1) * 50px);
                    z-index: 100;
                    display: flex;
                    justify-content: flex-start;
                    align-items: center;
                    gap: calc(var(--exp-scale, 1) * 0px);
                    margin: 0;
                    padding: calc(var(--exp-scale, 1) * 15px) calc(var(--exp-scale, 1) * 15px) calc(var(--exp-scale, 1) * 15px) calc(var(--exp-scale, 1) * 15px);
                    background-color: #333;
                    border-top: none;
                    border-bottom-left-radius: calc(var(--exp-scale, 1) * 0px);
                    border-bottom-right-radius: calc(var(--exp-scale, 1) * 0px);
                    box-sizing: border-box;
                }
                #stj_export_modal #stj_keywords_container {
                    position: relative;
                    z-index: 1;
                    margin-top: var(--stj-fixed-top-offset) !important;
                    padding-bottom: calc(var(--exp-scale, 1) * 90px) !important;
                    max-height: calc(100vh - var(--stj-fixed-top-offset));
                    overflow: auto !important;
                    box-sizing: border-box;
                    top: calc(var(--exp-scale, 1) * 60px);
                }
                #stj_export_modal[data-stj-has-standalone="1"] #stj_keywords_container {
                    top: calc(var(--exp-scale, 1) * 190px);
                }
                #stj_export_modal[data-stj-has-standalone="0"] #stj_keywords_container {
                    top: calc(var(--exp-scale, 1) * 60px);
                }
                #stj_export_modal #stj_keywords_container.stj-tree-mode {
                    position: relative !important;
                    margin-top: calc(var(--exp-scale, 1) * 8px) !important;
                    z-index: 1;
                }
                #stj_export_modal #stj_standalone_body {
                    position: relative;
                    z-index: 100;
                    width: 100% !important;
                    max-height: calc(var(--exp-scale, 1) * 172px);
                    overflow-y: auto;
                    overflow-x: auto;
                }
                #stj_export_modal #stj_test_toggle {
                    display: inline-block;
                    width: 45%;
                    padding: 0px 12px;
                    margin: 0 0 0px 0;
                    background: #000000;
                    color: #fff;
                    border: 1px solid #ffffff;
                    border-radius: 4px;
                    font-size: 14px;
                    font-weight: bold;
                    cursor: pointer;
                    text-align: left;
                    box-sizing: border-box;
                    font-size: calc(var(--exp-scale, 1) * 14px) !important;
                }
                #stj_export_modal #stj_test_toggle:hover {
                    background: #4299e1;
                }
                #stj_export_modal .stj-top-section {
                    display: flex;
                    gap: calc(var(--exp-scale, 1) * 20px);
                    margin-bottom: calc(var(--exp-scale, 1) * 25px);
                    align-items: stretch;
                    display: none !important;
                }
                #stj_export_modal #stj_top_header_bar {
                    position: fixed !important;
                    top: 0 !important;
                    left: auto !important;
                    right: 0 !important;
                    width: 70.5vw !important;
                    min-width: calc(var(--exp-scale, 1) * 500px) !important;
                    z-index: 300 !important;
                    display: flex !important;
                    flex-direction: row !important;
                    align-items: center !important;
                    gap: calc(var(--exp-scale, 1) * 8px);
                    margin: 0 !important;
                    padding: calc(var(--exp-scale, 1) * 6px) calc(var(--exp-scale, 1) * 12px);
                    background: #333;
                    border-bottom: 1px solid #4a5568;
                    box-sizing: border-box;
                }
                #stj_export_modal #stj_top_header_bar .stj-test-toggle {
                    min-width: calc(var(--exp-scale, 1) * 100px);
                    padding: 6px 12px;
                    background: #000000;
                    color: #fff;
                    border: 1px solid #ffffff;
                    border-radius: 4px;
                    font-size: calc(var(--exp-scale, 1) * 14px);
                    font-weight: bold;
                    cursor: pointer;
                    text-align: center;
                    box-sizing: border-box;
                    white-space: nowrap;
                }
                #stj_export_modal #stj_top_header_bar #stj_special_toggle {
                    flex: 0 0 auto;
                    width: auto;
                    min-width: calc(var(--exp-scale, 1) * 180px);
                    margin: 0;
                    color: rgb(255, 255, 255) !important;
                }
                #stj_export_modal #stj_top_header_bar #stj_lora_toggle:hover {
                    background: #5f36b3
                }
                #stj_export_modal #stj_top_header_bar #stj_test_toggle {
                    width: auto;
                    margin: 0px 0px 0px 47vw;
                }
                #stj_export_modal .stj-horizontal-panel-body {
                    display: flex;
                    flex-direction: row;
                    flex-wrap: wrap;
                    align-items: flex-start;
                    gap: calc(var(--exp-scale, 1) * 0px);
                    padding: calc(var(--exp-scale, 1) * 0px);
                    margin: 0 0 calc(var(--exp-scale, 1) * 0px) 0;
                    background: none;
                    border: 0px solid #4a5568;
                    border-radius: 0px;
                    overflow-x: auto;
                    width: 50vw !important;
                }               
                #stj_export_modal .stj-horizontal-panel-body .stj-special-item,
                #stj_export_modal .stj-horizontal-panel-body .stj-standalone-cell-item {
                    flex: 0 0 auto;
                    width: calc(var(--exp-scale, 1) * 160px);
                    height: calc(var(--exp-scale, 1) * 160px);
                    margin: 0;
                }
                #stj_export_modal #stj_special_body,
                #stj_export_modal #stj_special_body * {
                    color: rgb(0, 0, 0);
                }
                #stj_export_modal #stj_special_toggle {
                    color: rgb(0, 0, 0) !important;
                }
                #stj_export_modal #stj_special_body.stj-active-top-panel,
                #stj_export_modal #stj_wildcard_body.stj-active-top-panel,
                #stj_export_modal #stj_lora_body.stj-active-top-panel,
                #stj_export_modal #stj_test_body.stj-active-top-panel {
                    position: fixed !important;
                    top: calc(var(--exp-scale, 1) * 42px) !important;
                    left: auto !important;
                    right: calc(var(--exp-scale, 1) * 12px) !important;
                    width: calc(70.5vw - var(--exp-scale, 1) * 24px) !important;
                    min-width: calc(var(--exp-scale, 1) * 476px) !important;
                    max-height: 65vh;
                    overflow-y: auto;
                    overflow-x: auto;
                    z-index: 250 !important;
                    background: #333 !important;
                    border: 1px solid #eee !important;
                    border-radius: calc(var(--exp-scale, 1) * 6px);
                    padding: calc(var(--exp-scale, 1) * 10px);
                    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.75);
                    box-sizing: border-box;
                }
                #stj_export_modal .stj-special-label {
                    color: rgb(255, 255, 255) !important;
                    z-index: 10;
                    font-size: calc(var(--exp-scale, 1) * 14px);
                }
                #stj_export_modal .stj-special-preview {
                    position: absolute;
                    width: calc(var(--exp-scale, 1) * 160px);
                    height: calc(var(--exp-scale, 1) * 160px);
                    flex-shrink: 0;
                    border-radius: calc(var(--exp-scale, 1) * 8px);
                }
                #stj_export_modal .stj-image-preview {
                    width: calc(var(--exp-scale, 1) * 160px) !important;
                    height: calc(var(--exp-scale, 1) * 160px) ! important;
                    background-color: #000;
                    border: 2px dashed #000;
                    border-radius: calc(var(--exp-scale, 1) * 8px);
                    display: flex;
                    justify-content: center;
                    align-items: center;
                    overflow: hidden;
                    position: relative;
                    flex-shrink: 0;
                    box-sizing: border-box;
                    user-select: none;
                }
                #stj_export_modal #stj_standalone_toggle {
                    display: none !important;
                }
                #stj_export_modal .stj-standalone-empty {
                    color: #a0aec0;
                    padding: 4px 2px;
                }
                #gic-delete-image-button {
                    width: calc(var(--exp-scale, 1) * 50px)
                }
                #gic-unregister-button {
                    width: calc(var(--exp-scale, 1) * 50px)
                }
                #rpw-modal .rpw-header {
                    background-color: #700;
                    padding: 1px 16px;
                }
                #crl-modal {
                  border-color: #eee;
                }
                #crl-modal .crl-top-header {
                  background-color: #111111;
                  color: #eee;
                }
                #crl-modal .rpw-header {
                  background-color: #5f36b3;
                }
                #crl-modal .crl-add-row {
                  background-color: #111;
                }
                #crl-modal .crl-list {
                  background-color: #111;
                }
                #stj_export_modal #stj_top_header_bar #stj_lora_toggle:hover {
                    background: #5f36b3 !important;
                }
                #stj_export_modal #stj_top_header_bar #stj_special_toggle:hover {
                    background: #888 !important
                }
                #crl-modal .crl-top-header {
                  visibility: collapse;
                }
            `;
            document.head.appendChild(s);
        }

        document.body.appendChild(modal);

        function syncFixedTopHeaderOffset() {
            const modalEl = document.getElementById('stj_export_modal');
            const barEl = document.getElementById('stj_top_header_bar');
            const secEl = document.getElementById('stj_test_section');
            if (!modalEl || !barEl || !secEl) return;
        
            const barH = barEl.getBoundingClientRect().height || 0;
            const secH = secEl.getBoundingClientRect().height || 0;
            const totalOffset = Math.ceil(barH + secH + 8);
            if (totalOffset > 0) {
                modalEl.style.setProperty('--stj-fixed-top-offset', `${totalOffset}px`);
                secEl.style.top = `${Math.ceil(barH)}px`;
            }
        }

        if (!window.__stjFixedTopObserverInstalled) {
            window.__stjFixedTopObserverInstalled = true;
            const ro = new ResizeObserver(() => requestAnimationFrame(syncFixedTopHeaderOffset));
            const bar = document.getElementById('stj_top_header_bar');
            const sec = document.getElementById('stj_test_section');
            if (bar) ro.observe(bar);
            if (sec) ro.observe(sec);
            window.addEventListener('resize', () => requestAnimationFrame(syncFixedTopHeaderOffset));
        }
        requestAnimationFrame(syncFixedTopHeaderOffset);
        
        stjModalEl = modal;
        syncStandaloneContainerTopState();

        createConfirmDialog();
        createMessageDialog();

        modal.addEventListener('click', (e) => e.stopPropagation());

        // ★ ヘッダーのトグルボタン一括設定
        const TOP_PANEL_CONFIGS = [
            { btnId: 'stj_special_toggle',  bodyId: 'stj_special_body',  baseKey: 'stj.special.toggle_label', baseFb: 'デフォルト＆サムネ' },
            { btnId: 'stj_lora_toggle',     bodyId: 'stj_lora_body',     baseKey: 'stj.header.lora',            baseFb: 'LoRA' },
            { btnId: 'stj_test_toggle',     bodyId: 'stj_test_body',     baseKey: 'stj.header.title',           baseFb: '🔍 リアルタイムキーワード反応テスト' },
        ];
        
        function closeTopPanel(cfg) {
            const body = document.getElementById(cfg.bodyId);
            const btn = modal.querySelector(`#${cfg.btnId}`);
            if (body) {
                if (cfg.btnId === 'stj_special_toggle') {
                    const topSpecialContainer = modal.querySelector('.stj-top-section .stj-special-container');
                    modal.querySelectorAll('#stj_special_body .stj-special-item').forEach((spItem) => {
                        if (topSpecialContainer) topSpecialContainer.appendChild(spItem);
                    });
                }
                body.classList.remove('stj-active-top-panel');
                body.style.display = 'none';
            }
            if (btn) {
                const baseText = _t(cfg.baseKey, cfg.baseFb).replace(/\s*[▼▲]$/, '').trim();
                btn.textContent = `${baseText} ▼`;
                btn.classList.remove('is-open');
            }
        }
        
        function openTopPanel(cfg) {
            const body = document.getElementById(cfg.bodyId);
            const btn = modal.querySelector(`#${cfg.btnId}`);
            if (!body) return;
        
            // 他のパネルをすべて閉じる（最大1つだけ開く）
            for (const other of TOP_PANEL_CONFIGS) {
                if (other.btnId !== cfg.btnId) {
                    closeTopPanel(other);
                }
            }
        
            if (cfg.btnId === 'stj_special_toggle') {
                modal.querySelectorAll('.stj-top-section .stj-special-item').forEach((spItem) => {
                    body.appendChild(spItem);
                    updateCellPreview(spItem);
                });
                body.style.display = 'flex';
            } else {
                body.style.display = 'block';
                if (cfg.btnId === 'stj_lora_toggle') {
                    renderLoraPanel();
                }
            }
        
            body.classList.add('stj-active-top-panel');
        
            if (btn) {
                const baseText = _t(cfg.baseKey, cfg.baseFb).replace(/\s*[▼▲]$/, '').trim();
                btn.textContent = `${baseText} ▲`;
                btn.classList.add('is-open');
            }
        }
        
        TOP_PANEL_CONFIGS.forEach((cfg) => {
            const btn = modal.querySelector(`#${cfg.btnId}`);
            if (!btn) return;
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const body = document.getElementById(cfg.bodyId);
                const isOpen = !!(body && body.style.display !== 'none' && body.classList.contains('stj-active-top-panel'));
                if (isOpen) {
                    closeTopPanel(cfg);
                } else {
                    openTopPanel(cfg);
                }
            });
        });

        const standaloneBody = document.getElementById('stj_standalone_body');
        if (standaloneBody) {
            standaloneBody.style.display = 'flex';
        }
        
        const testInput = document.getElementById('stj_test_input');
        if (testInput) testInput.addEventListener('input', runLiveTest);

        const helpBtn = document.getElementById('stj_help_button');
        const syntaxGuide = document.getElementById('stj_syntax_guide');
        if (helpBtn && syntaxGuide) {
            helpBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                syntaxGuide.classList.toggle('stj-help-visible');
            });
        }

        if (!helpOutsideHandlerInstalled) {
            helpOutsideHandlerInstalled = true;
            document.addEventListener('click', (e) => {
                const guideEl = document.getElementById('stj_syntax_guide');
                const btnEl = document.getElementById('stj_help_button');
                if (!guideEl || !guideEl.classList.contains('stj-help-visible')) return;
                if (btnEl && btnEl.contains(e.target)) return;
                if (guideEl.contains(e.target)) return;
                guideEl.classList.remove('stj-help-visible');
            }, true);
        }

// ============================================================
// ★ 新規エントリ作成中オーバーレイ + 高速反映待ち
// ============================================================
let newEntryCreationToken = 0;

function showNewEntryCreatingOverlay() {
    hideNewEntryCreatingOverlay();

    const overlay = document.createElement('div');
    overlay.id = 'stj-new-entry-creating-overlay';
    overlay.textContent = _t('stj.toast.newentrycreating', '新規エントリ作成中…');

    Object.assign(overlay.style, {
        position: 'fixed',
        left: '50%',
        bottom: '50%',
        transform: 'translateX(-50%)',
        zIndex: '30000',
        padding: '10px 18px',
        borderRadius: '8px',
        background: 'rgba(20, 20, 20, 0.92)',
        color: '#fff',
        fontSize: 'calc(var(--exp-scale, 1) * 14px)',
        fontWeight: '600',
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.45)',
        pointerEvents: 'none',
        whiteSpace: 'nowrap',
    });

    document.body.appendChild(overlay);
}

function hideNewEntryCreatingOverlay() {
    document.getElementById('stj-new-entry-creating-overlay')?.remove();
}

function getStandaloneCellElements() {
    return Array.from(
        document.querySelectorAll('#stj_keywords_container .stj-keyword-item')
    );
}

async function waitForNewStandaloneCell(beforeUids, beforeCount, timeoutMs = 5000) {
    const token = ++newEntryCreationToken;
    const charName =
        detectCharacterNameFromDOM(
            document.getElementById('stj_char_name_display')?.textContent
        ) ||
        detectCharacterNameFromDOM();

    const startedAt = Date.now();
    let lastError = null;

    while (Date.now() - startedAt < timeoutMs) {
        if (token !== newEntryCreationToken) {
            return false;
        }

        try {
            if (charName) {
                await syncEditorWithLatestLorebook(charName);
            }
        } catch (err) {
            lastError = err;
        }

        const cells = getStandaloneCellElements();
        const hasNewUid = cells.some((cell) => {
            const uid = getCellUid(cell);
            return uid && !beforeUids.has(uid);
        });
        
        if (hasNewUid && cells.length > beforeCount) {
            refreshAllCellPreviews(300);
            return true;
        }

        await new Promise(resolve => setTimeout(resolve, 80));
    }

    if (lastError) {
        console.warn('[STJ Editor] 新規エントリの高速反映待ちでエラー:', lastError);
    }

    return false;
}

const addBtn = document.getElementById('stj_add_keyword');
if (addBtn) {
    addBtn.addEventListener('click', async (e) => {
        e.stopPropagation();

        console.log('[STJ Editor] 新規ボタン クリック検出', {
            isDialogActive,
            addBtnDisabled: addBtn.disabled,
            worldPopupNew: !!document.getElementById('world_popup_new'),
        });

        if (isDialogActive) {
            console.warn('[STJ Editor] isDialogActive=true のため新規エントリ作成を中止しました');
            return;
        }

        const beforeCells = getStandaloneCellElements();
        const beforeUids = new Set(
            beforeCells
                .map(cell => getCellUid(cell))
                .filter(uid => uid)
        );
        const beforeCount = beforeCells.length;

        addBtn.disabled = true;
        showNewEntryCreatingOverlay();

        try {
            autoSave({ immediate: true });

            const newEntryBtn = document.getElementById('world_popup_new');
            if (!newEntryBtn) {
                throw new Error('world_popup_new button not found');
            }

            newEntryBtn.click();

            // WORLDINFO_UPDATED の遅延同期を待たず、独立セルの出現を高速に監視する
            const appeared = await waitForNewStandaloneCell(
                beforeUids,
                beforeCount,
                5000
            );

            if (stjModalEl) {
                stjModalEl.style.display = 'block';
            }

            runLiveTest();

            if (!appeared) {
                const charName =
                    detectCharacterNameFromDOM(
                        document.getElementById('stj_char_name_display')?.textContent
                    ) ||
                    detectCharacterNameFromDOM();

                if (charName) {
                    await syncEditorWithLatestLorebook(charName);
                }
            }
        } catch (err) {
            console.warn('[STJ Editor] 新規エントリ作成に失敗:', err);

            const showToast = window.GicApi?.showBottomToast;
            if (typeof showToast === 'function') {
                showToast(
                    _t('stj.toast.newentryfailed', '新規エントリの作成に失敗しました'),
                    '',
                    'error'
                );
            }
        } finally {
            hideNewEntryCreatingOverlay();
            addBtn.disabled = false;
        }
    });
}

        const cancelBtn = document.getElementById('stj_cancel_export');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (isDialogActive) return;
                closeExportModal();
            });
        }

        const updateTreeBtn = modal.querySelector('#stj_update_tree');
        if (updateTreeBtn) {
            updateTreeBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (isDialogActive || updateTreeBtn.disabled) return;
                updateTreeBtn.disabled = true;
                try {
                    await restartJsonTree();
                } catch (error) {
                    console.warn('[STJ Editor] JSONツリー更新ボタン処理エラー:', error);
                } finally {
                    updateTreeBtn.disabled = false;
                }
            });
        }

        modal.querySelectorAll('.stj-special-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.closest('button')) return;
                if (isDialogActive) return;
                openCellModal(item);
            });
        });

        const firstItem = modal.querySelector('.stj-keyword-item');
        if (firstItem) attachKeywordRowListeners(firstItem, 0);
        setupCellDropTargets(modal);

        installGlobalDropInterceptor();
        installCustomDropListener();

        const defaultCell = modal.querySelector('.stj-special-item:nth-child(1)');
        const thumbnailCell = modal.querySelector('.stj-special-item:nth-child(2)');
        if (defaultCell) updateCellPreview(defaultCell);
        if (thumbnailCell) updateCellPreview(thumbnailCell);
    }

    function setupImageDeletedListener() {
        if (window.__stjImageDeletedListenerInstalled) return;
        window.__stjImageDeletedListenerInstalled = true;

        window.addEventListener('gic-image-deleted', (e) => {
            const { charName, fileNames } = e.detail || {};
            if (!charName || !Array.isArray(fileNames) || fileNames.length === 0) return;

            const deleteSet = new Set(fileNames.map(n => String(n)));

            try {
                const ctx = getSTContext();
                let char = null;
                if (ctx?.characterId !== undefined && ctx?.characters?.[ctx.characterId]?.name === charName) {
                    char = ctx.characters[ctx.characterId];
                }
                if (!char && ctx?.character?.name === charName) {
                    char = ctx.character;
                }
                if (!char && Array.isArray(ctx?.characters)) {
                    char = ctx.characters.find(c => c?.name === charName);
                }

                const ext = char?.data?.extensions?.image_display_extension;
                if (ext && typeof ext === 'object') {
                    let dataChanged = false;
                    const newExt = {};

                    for (const [key, val] of Object.entries(ext)) {
                        const processValue = (v) => {
                            if (Array.isArray(v)) {
                                const filtered = v.filter(p => {
                                    if (typeof p !== 'string') return true;
                                    const fn = extractFileNameFromPath(p);
                                    if (!fn) return true;
                                    const resolved = resolveThumbToOriginal(fn);
                                    if (deleteSet.has(fn) || deleteSet.has(resolved)) {
                                        dataChanged = true;
                                        return false;
                                    }
                                    return true;
                                });
                                if (filtered.length === 0) return [];
                                return filtered.length === 1 ? filtered[0] : filtered;
                            } else if (typeof v === 'string') {
                                const fn = extractFileNameFromPath(v);
                                if (fn) {
                                    const resolved = resolveThumbToOriginal(fn);
                                    if (deleteSet.has(fn) || deleteSet.has(resolved)) {
                                        dataChanged = true;
                                        return [];
                                    }
                                }
                                return v;
                            }
                            return v;
                        };
                        const result = processValue(val);
                        if (result !== null) newExt[key] = result;
                    }

                    if (dataChanged) {
                        window.CharStore?.saveCharacterExtension?.(
                            'image_display_extension', newExt, { immediate: true, replace: true }
                        );
                        try {
                            window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                                detail: { charName, imageMap: newExt }
                            }));
                        } catch (e) { /* ignore */ }
                    }
                }
            } catch (e) {
                console.warn('[STJ Editor] character.data クリーンアップ失敗:', e);
            }

            const nameEl = document.getElementById('stj_char_name_display');
            const editorCharName = nameEl ? nameEl.textContent : '';
            if (!editorCharName || editorCharName !== charName) {
                return;
            }

            let removedCount = 0;

            document.querySelectorAll('.stj-special-item, .stj-keyword-item').forEach(cell => {
                const currentImages = getCellImages(cell);
                if (currentImages.length === 0) return;

                const filtered = currentImages.filter(fn => {
                    const clean = String(fn).trim();
                    if (!clean) return false;
                    const resolved = resolveThumbToOriginal(clean);
                    if (deleteSet.has(clean) || deleteSet.has(resolved)) {
                        removedCount++;
                        return false;
                    }
                    return true;
                });

                if (filtered.length !== currentImages.length) {
                    setCellImages(cell, filtered);
                    updateCellPreview(cell);

                    if (currentModalCell === cell && currentCellModal && currentCellModal.classList.contains('visible')) {
                        renderCellModalGrid(cell).catch(e => console.warn('[STJ Editor] render error:', e));
                    }
                }
            });

            if (removedCount > 0) {
                autoSave({ immediate: true });
                try { runLiveTest(); } catch (e) { /* ignore */ }
            }
        });
    }

    const AUTO_SYNC_COMMON_RULE_NAME = '00_共通ルール';

    function normalizeCellImages(val) {
        if (!val) return [];
        if (Array.isArray(val)) return val.filter(v => typeof v === 'string');
        if (typeof val === 'string') return [val];
        return [];
    }

    function getCurrentImageMapFromCharData(charName) {
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            if (!char || char.name !== charName) return null;
            const ext = char?.data?.extensions?.image_display_extension;
            if (!ext || typeof ext !== 'object') return {};
            return JSON.parse(JSON.stringify(ext));
        } catch (e) {
            console.warn('[STJ Editor] getCurrentImageMapFromCharData error:', e);
            return null;
        }
    }

    function saveImageMapToCharData(charName, imageMap) {
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            if (!char || char.name !== charName) {
                return false;
            }
            if (!char.data) char.data = {};
            if (!char.data.extensions) char.data.extensions = {};
            char.data.extensions.image_display_extension = imageMap;
            window.CharStore?.saveCharacterExtension?.(
                'image_display_extension',
                imageMap,
                { immediate: true, replace: true }
            );
            // ★ キャラクター本体の保存も行う（PNG/JSON に即反映）
            try {
                if (typeof window.saveCharacterDebounced === 'function') {
                    window.saveCharacterDebounced();
                } else if (typeof ctx?.saveCharacterDebounced === 'function') {
                    ctx.saveCharacterDebounced();
                }
            } catch (e) { /* ignore */ }
            window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                detail: { charName, imageMap }
            }));
            return true;
        } catch (e) {
            console.warn('[STJ Editor] saveImageMapToCharData error:', e);
            return false;
        }
    }

    function isCommonRuleName(name) {
        if (!name) return false;
        const trimmed = String(name).trim();
        if (!trimmed) return false;
        if (trimmed === AUTO_SYNC_COMMON_RULE_NAME) return true;
        if (trimmed.startsWith(AUTO_SYNC_COMMON_RULE_NAME)) return true;
        return false;
    }

    function _isEmptyImageValue(v) {
        if (v === null || v === undefined) return true;
        if (Array.isArray(v)) return v.length === 0;
        if (typeof v === 'string') return v.trim() === '';
        return false;
    }

    function _restoreImageMapFromBagState(charName) {
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            if (!char || char.name !== charName) return null;
            const bagState = char?.data?.extensions?.image_display_bag_state;
            if (!bagState || typeof bagState !== 'object') return null;

            const restored = {};
            for (const [bagKey, state] of Object.entries(bagState)) {
                if (!bagKey.startsWith('kw::')) continue;
                const kw = bagKey.slice('kw::'.length);
                const flags = state?.flags || {};
                const files = Object.keys(flags).filter(p => typeof p === 'string' && p);
                if (files.length > 0) {
                    restored[kw] = files.length === 1 ? files[0] : files;
                }
            }
            if (Object.keys(restored).length === 0) return null;
            return restored;
        } catch (e) {
            console.warn('[STJ Editor] bag_state 復元エラー:', e);
            return null;
        }
    }

    function _countImageFiles(v) {
        if (Array.isArray(v)) return v.length;
        if (typeof v === 'string' && v) return 1;
        return 0;
    }

    function _parseImageFileKey(charName, fileName) {
        if (!fileName || typeof fileName !== 'string') return null;
        const base = fileName.replace(/\.(png|jpe?g|webp|gif|avif|bmp)$/i, '');
        const tsMatch = base.match(/_(\d{4}-\d{2}-\d{2}@\d{2}h\d{2}m\d{2}s\d{3}ms)$/);
        if (!tsMatch) return null;
        const beforeTs = base.slice(0, base.length - tsMatch[0].length);
        if (beforeTs === charName) return '__default__';
        const prefix = `${charName}_`;
        if (!beforeTs.startsWith(prefix)) return null;
        const rest = beforeTs.slice(prefix.length);
        if (rest === '') return '__default__';
        if (/^\d+$/.test(rest)) return rest;
        return null;
    }

    const _diskScanCache = new Map();
    const DISK_SCAN_TTL_MS = 5000;

    async function _scanImagesFromDisk(charName) {
        if (!charName) return {};

        const cached = _diskScanCache.get(charName);
        if (cached && Date.now() - cached.ts < DISK_SCAN_TTL_MS) {
            return cached.data;
        }

        try {
            const origFetch = window.__gicOriginalFetch || window.fetch;
            let headers = { 'Content-Type': 'application/json' };
            try {
                const ctx = getSTContext();
                if (ctx && typeof ctx.getRequestHeaders === 'function') {
                    const h = ctx.getRequestHeaders();
                    if (h && typeof h === 'object') headers = h;
                }
            } catch (e) { /* ignore */ }

            const resp = await origFetch.call(window, '/api/images/list', {
                method: 'POST',
                headers,
                body: JSON.stringify({ folder: charName }),
            });
            if (!resp.ok) return {};
            const files = await resp.json();
            if (!Array.isArray(files)) return {};

            const grouped = {};
            for (const f of files) {
                if (typeof f !== 'string') continue;
                if (/_thum\.png$/i.test(f)) continue;
                if (/_img_thum\.png$/i.test(f)) continue;
                const key = _parseImageFileKey(charName, f);
                if (!key) continue;
                if (!grouped[key]) grouped[key] = [];
                grouped[key].push(`user/images/${charName}/${f}`);
            }

            _diskScanCache.set(charName, { data: grouped, ts: Date.now() });
            return grouped;
        } catch (e) {
            console.warn('[STJ Editor] _scanImagesFromDisk error:', e);
            return {};
        }
    }

    function _invalidateDiskScanCache(charName) {
        if (charName) _diskScanCache.delete(charName);
        else _diskScanCache.clear();
    }

    async function _restoreImageMapUnified(charName) {
        const restored = {};

        const bagMap = _restoreImageMapFromBagState(charName);
        if (bagMap) {
            for (const [k, v] of Object.entries(bagMap)) {
                restored[k] = v;
            }
        }

        const diskMap = await _scanImagesFromDisk(charName);
        for (const [k, v] of Object.entries(diskMap)) {
            if (k === '__default__') {
                if (!('default' in restored) || _isEmptyImageValue(restored['default'])) {
                    restored['default'] = v;
                }
            } else {
                if (!(k in restored) || _isEmptyImageValue(restored[k])) {
                    restored[k] = v;
                }
            }
        }

        return restored;
    }

    function getEntryKeyword(entry) {
        if (!entry) return '';
        const comment = (typeof entry.comment === 'string' ? entry.comment.trim() : '');
        if (comment && !isCommonRuleName(comment)) return comment;
        const keys = getEntryKeys(entry);
        if (keys.length > 0 && String(keys[0]).trim()) return String(keys[0]).trim();
        return '';
    }

    async function handleImageGeneratedForKeyword(e) {
        const { charName, entryKey, fileName } = e.detail || {};
        if (!charName || !entryKey || !fileName) return;

        const currentCharName = detectCharacterNameFromDOM();
        if (currentCharName !== charName) {
            return;
        }

        if (isCommonRuleName(entryKey)) {
            return;
        }

        const worldName = getCharacterWorldInfoName();
        if (!worldName) {
            return;
        }

        try {
            window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
        } catch (err) { /* ignore */ }

        let entries = null;
        try {
            entries = await loadWorldInfoEntries(worldName);
        } catch (err) { /* ignore */ }
        if (!entries) {
            return;
        }

        const list = Array.isArray(entries) ? entries : Object.values(entries);

        let entryExists = false;
        for (const entry of list) {
            if (!entry) continue;
            const comment = (typeof entry.comment === 'string' ? entry.comment.trim() : '');
            const keys = getEntryKeys(entry);
            const firstKey = keys.length > 0 ? String(keys[0]).trim() : '';
            if (comment === entryKey || firstKey === entryKey) {
                entryExists = true;
                break;
            }
        }

        if (!entryExists) {
            return;
        }

        const imageMap = getCurrentImageMapFromCharData(charName);
        if (!imageMap) return;

        if (!Object.prototype.hasOwnProperty.call(imageMap, entryKey)) {
            imageMap[entryKey] = [];
        }

        const fullPath = `user/images/${charName}/${fileName}`;
        const currentList = normalizeCellImages(imageMap[entryKey]);

        const isDuplicate = currentList.some(p => {
            if (typeof p !== 'string') return false;
            const base = p.split('/').pop().split('?')[0].split('#')[0];
            try { return decodeURIComponent(base) === fileName; } catch (err) { return base === fileName; }
        });
        if (isDuplicate) {
            return;
        }

        currentList.push(fullPath);
        imageMap[entryKey] = currentList;

        saveImageMapToCharData(charName, imageMap);

        if (stjModalEl && stjModalEl.style.display === 'block') {
            try {
                populateFormFromImageMap(imageMap);
                autoSave({ immediate: true });
            } catch (err) {
                console.warn('[STJ Editor] UI 更新エラー:', err);
            }
        }
    }

    // ============================================================
    // ★ 起動時・キャラロード時の全データソース強制クリーニング
    //   - image_display_bag_state は独立した関数で処理
    //   - image_display_extension のキーも有効とみなす
    // ============================================================
    async function forceCleanAllDataSourcesOnLoad(charName) {
        if (!charName) return { ok: false, reason: 'no_char' };
        console.log(`[STJ Editor] 🧹 起動時/切替時 全データソースクリーニング開始: ${charName}`);
        
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (!char || char.name !== charName) {
            return { ok: false, reason: 'char_mismatch' };
        }
        
        const worldName = getCharacterWorldInfoName();
        let validKeywords = new Set(['default', 'thumbnail']);
        let entriesLoaded = false;

        if (worldName) {
            try {
                const entries = await loadWorldInfoEntries(worldName);
                if (entries && typeof entries === 'object' && Object.keys(entries).length > 0) {
                    entriesLoaded = true;
                    for (const entry of Object.values(entries)) {
                        if (!entry) continue;
                        const comment = typeof entry.comment === 'string' ? entry.comment.trim() : '';
                        if (comment) {
                            validKeywords.add(comment);
                            const normalizedComment = comment.replace(/\s*[（(](?:常時有効|無効|Constant|Disabled)[）)]\s*$/i, '').trim();
                            if (normalizedComment) validKeywords.add(normalizedComment);
                        }
                        for (const k of getEntryKeys(entry)) {
                            const trimmed = String(k || '').trim();
                            if (trimmed) validKeywords.add(trimmed);
                        }
                        const uid = getEntryUid(entry);
                        if (uid) {
                            validKeywords.add(uid);
                            validKeywords.add(`__uid__${uid}`);
                        }
                    }
                }
            } catch (e) {
                console.warn('[STJ Editor] ロアブックエントリ取得エラー:', e);
            }
        }

        if (!entriesLoaded) {
            console.warn('[STJ Editor] ロアブックエントリ未取得のため画像マッピングクリーニングをスキップ:', worldName || '(no world)');
            return { ok: false, reason: 'entries_unavailable' };
        }

        let totalRemoved = 0;
        
        // ★ 追加: _backup もクリーニング（エクスポート時の復活を防止）
        try {
            if (typeof window.CharStore?.cleanupBackupForChar === 'function') {
                const backupRemoved = window.CharStore.cleanupBackupForChar(char, validKeywords);
                totalRemoved += backupRemoved;
            }
        } catch (e) {
            console.warn('[STJ Editor] _backup クリーニングエラー:', e);
        }

        // 1. image_display_extension のクリーニング
        try {
            const ext = char.data?.extensions?.image_display_extension;
            if (ext && typeof ext === 'object') {
                let changed = false;
                const orphanedKeys = new Set();
                for (const [key, val] of Object.entries(ext)) {
                    if (key === 'default' || key === 'thumbnail') continue;
                    if (val === null || val === undefined) {
                        delete ext[key];
                        orphanedKeys.add(key);
                        changed = true;
                        continue;
                    }
                    const trimmedKey = String(key).trim();
                    const hasValidPart = isValidKeywordKey(trimmedKey, validKeywords);

                    if (!hasValidPart) {
                        console.log(`[STJ Editor] 🧹 image_display_extension から残骸削除: "${key}"`);
                        delete ext[key];
                        orphanedKeys.add(key);
                        changed = true;
                    }
                }
                if (changed) {
                    char.data.extensions.image_display_extension = ext;
                    if (orphanedKeys.size > 0) {
                        orphanedKeys.forEach(key => _explicitlyDeletedKeys.add(key));
                        window.ImageDisplayTombstones?.markDeleted?.(charName, Array.from(orphanedKeys));
                        _stjDetachOrphanedKeysFromBagAndSettings(charName, orphanedKeys);
                        const editorCharName =
                            document.getElementById('stj_char_name_display')?.textContent?.trim() ||
                            detectCharacterNameFromDOM() ||
                            '';
                        if (editorCharName === charName) {
                            document.querySelectorAll('#stj_keywords_container .stj-keyword-item').forEach(cell => {
                                if (orphanedKeys.has(getCellKeyword(cell).trim())) cell.remove();
                            });
                        }
                        totalRemoved += orphanedKeys.size;
                    }
                    if (window.CharStore?.saveCharacterExtension) {
                        await window.CharStore.saveCharacterExtension('image_display_extension', ext, {
                            immediate: true,
                            replace: true,
                            unsetKeys: Array.from(orphanedKeys),
                        });
                    }
                    if (window.CharStore?.flushCharacterExtension) {
                        await window.CharStore.flushCharacterExtension('image_display_extension');
                    }
                    try {
                        window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                            detail: { charName, imageMap: ext },
                        }));
                    } catch (e) { /* ignore */ }
                }
            }
        } catch (e) {
            console.warn('[STJ Editor] image_display_extension クリーニングエラー:', e);
        }
        
        // 2. image_display_bag_state のクリーニング
        try {
            const bagState = char.data?.extensions?.image_display_bag_state;
            if (bagState && typeof bagState === 'object') {
                let changed = false;
                for (const [key, state] of Object.entries(bagState)) {
                    if (key === '__default__') continue;
                    const match = key.match(/^(?:kw|ek)::(.+)$/);
                    if (!match) {
                        console.log(`[STJ Editor] 🧹 image_display_bag_state から無効キー削除: "${key}"`);
                        delete bagState[key]; // ★ null ではなく delete を使用
                        changed = true;
                        continue;
                    }
                    const kw = match[1];
                    if (!validKeywords.has(kw)) {
                        console.log(`[STJ Editor] 🧹 image_display_bag_state から残骸削除: "${key}"`);
                        delete bagState[key]; // ★ null ではなく delete を使用
                        changed = true;
                    }
                }
                if (changed) {
                    // ★ クリーンなオブジェクトを渡す
                    if (window.CharStore?.saveCharacterExtension) {
                        await window.CharStore.saveCharacterExtension('image_display_bag_state', bagState, { immediate: true, replace: true });
                    }
                }
            }
        } catch (e) {
            console.warn('[STJ Editor] image_display_bag_state クリーニングエラー:', e);
        }
        
        // 3. lorebook_expansion のクリーニングは LorebookExpansion.js に委譲
        try {
            if (worldName && window.LorebookExpansion?.cleanupOrphanedLexData) {
                const result = await window.LorebookExpansion.cleanupOrphanedLexData(worldName);
                totalRemoved += result.removed || 0;
            }
        } catch (e) {
            console.warn('[STJ Editor] lorebook_expansion クリーニング委譲エラー:', e);
        }
        
        // ★ 追加: char.data.extensions.lorebook_expansion から無効なキーを delete する
        try {
            const lex = char.data?.extensions?.lorebook_expansion;
            if (lex && typeof lex === 'object') {
                let removed = 0;
                for (const [key, val] of Object.entries(lex)) {
                    const sepIdx = key.indexOf('\x1f');
                    if (sepIdx > 0) {
                        const keyWorld = key.slice(0, sepIdx);
                        const charKey = key.slice(sepIdx + 1);
                        if (keyWorld === worldName && !validKeywords.has(charKey)) {
                            console.log(`[STJ Editor] 🧹 lorebook_expansion から残骸削除: "${key}"`);
                            delete lex[key]; // ★ null ではなく delete を使用
                            removed++;
                        }
                    } else {
                        // 旧形式キーの場合もチェック
                        if (worldName && !validKeywords.has(key)) {
                             console.log(`[STJ Editor] 🧹 lorebook_expansion から残骸削除 (旧形式): "${key}"`);
                             delete lex[key]; // ★ null ではなく delete を使用
                             removed++;
                        }
                    }
                }
                if (removed > 0) {
                    if (window.CharStore?.saveCharacterExtension) {
                        await window.CharStore.saveCharacterExtension('lorebook_expansion', lex, { immediate: true, replace: true });
                    }
                    totalRemoved += removed;
                }
            }
        } catch (e) {
            console.warn('[STJ Editor] lorebook_expansion delete クリーニングエラー:', e);
        }
        
        // 4. キャラクター本体の保存を確実に完了させる
        try {
            if (typeof window.CharStore?.flushAll === 'function') {
                await window.CharStore.flushAll();
                console.log(`[STJ Editor] 💾 CharStore.flushAll() 完了`);
            } else if (typeof window.saveCharacterDebounced === 'function') {
                window.saveCharacterDebounced();
            }
        } catch (e) {
            console.warn('[STJ Editor] CharStore.flushAll() エラー:', e);
        }
        
        console.log(`[STJ Editor] ✅ 全データソースクリーニング完了: ${totalRemoved} 件削除`);
        return { ok: true, removed: totalRemoved };
    }
    
    // ============================================================
    // ★ image_display_bag_state のクリーニング（独立関数）
    //   - image_display_extension のキーも有効とみなす
    //   - ロアブックエントリのキーワードも有効とみなす
    //   - これにより、必要なデータが削除されるのを防ぐ
    // ============================================================
    async function cleanBagStateAgainstImageMapAndLorebook(charName, validKeywords) {
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char || char.name !== charName) return 0;
        
        const bagState = char.data?.extensions?.image_display_bag_state;
        if (!bagState || typeof bagState !== 'object') return 0;
        
        // image_display_extension のキーも有効とみなす
        const imageMap = char.data?.extensions?.image_display_extension;
        if (imageMap && typeof imageMap === 'object') {
            for (const key of Object.keys(imageMap)) {
                if (key === 'default' || key === 'thumbnail') continue;
                validKeywords.add(key);
            }
        }
        
        const cleaned = {};
        let removed = 0;
        
        for (const [key, state] of Object.entries(bagState)) {
            if (key === '__default__') {
                cleaned[key] = state;
                continue;
            }
            const match = key.match(/^(?:kw|ek)::(.+)$/);
            if (!match) {
                console.log(`[STJ Editor] 🧹 image_display_bag_state から無効キー削除: "${key}"`);
                removed++;
                continue;
            }
            const kw = match[1];
            if (!validKeywords.has(kw)) {
                console.log(`[STJ Editor] 🧹 image_display_bag_state から残骸削除: "${key}"`);
                removed++;
                continue;
            }
            cleaned[key] = state;
        }
        
        if (removed > 0) {
            char.data.extensions.image_display_bag_state = cleaned;
            if (window.CharStore?.saveCharacterExtension) {
                await window.CharStore.saveCharacterExtension('image_display_bag_state', cleaned, { immediate: true, replace: true });
            }
        }
        
        return removed;
    }
        
    function setupLorebookEntryWatcher() {
        if (window.__stjLorebookEntryWatcherInstalled) return;
        window.__stjLorebookEntryWatcherInstalled = true;

        const ctx = getSTContext();
        if (!ctx?.eventSource || !ctx?.eventTypes) {
            setTimeout(setupLorebookEntryWatcher, 1000);
            return;
        }

        const es = ctx.eventSource;
        const et = ctx.eventTypes;

        async function syncLorebookEntriesToImageMap() {
            if (_cellModalIsApplying || currentCellModal?.classList.contains('visible')) return false;
            const charName = detectCharacterNameFromDOM()
                || document.getElementById('stj_char_name_display')?.textContent
                || '';
            if (!charName) return false;
            return await syncEditorWithLatestLorebook(charName);
        }        
        
        const syncLater = (delay = 500) => {
            const generation = _stjLorebookSyncGeneration;
            setTimeout(() => {
                if (generation !== _stjLorebookSyncGeneration || _cellModalIsApplying) return;
                syncLorebookEntriesToImageMap()
                    .then(() => scheduleUnifiedBundleExport('', 800))
                    .catch(e => console.warn('[STJ Editor] syncLorebook error:', e));
            }, delay);
        };

        const worldInfoSyncEvents = [
            et.WORLDINFO_UPDATED,
            et.WORLDINFO_SETTINGS_UPDATED,
        ];

        worldInfoSyncEvents.forEach(name => {
            if (name && typeof es.on === 'function') {
                es.on(name, () => syncLater(50));
            }
        });

        const characterSyncEvents = [
            et.CHAT_CHANGED,
            et.CHARACTER_SELECTED,
            et.CHARACTER_PAGE_LOADED,
        ];
        characterSyncEvents.forEach(name => {
            if (name && typeof es.on === 'function') {
                es.on(name, async () => {
                    // ★ 追加: キャラクター選択時に全データソースをクリーニング
                    setTimeout(async () => {
                        try {
                            const charName = detectCharacterNameFromDOM();
                            if (charName) {
                                await forceCleanAllDataSourcesOnLoad(charName);
                            }
                        } catch (e) {
                            console.warn('[STJ Editor] キャラ選択時クリーニングエラー:', e);
                        }
                    }, 500);
                    syncLater(800);
                });
            }
        });
        
        ['CHAT_CHANGED', 'CHARACTER_SELECTED', 'CHARACTER_PAGE_LOADED'].forEach(name => {
            if (et[name] && typeof es.on === 'function') {
                es.on(et[name], () => syncLater(800));
            }
        });

        window.addEventListener('gic-image-generated-for-keyword', handleImageGeneratedForKeyword);
        
        // ★ 自動更新のためのイベントリスナーを追加
        window.addEventListener('lbe-lex-data-updated', (e) => {
            const { worldName } = e.detail || {};
            if (!worldName) return;
            const currentWorldName = getCharacterWorldInfoName();
            if (currentWorldName !== worldName) return;
            const container = document.getElementById('stj_keywords_container');
            if (!container || !container.classList.contains('stj-tree-mode')) return;
            setTimeout(() => {
                _stjScheduleTreeLayout();
            }, 100);
        });
        
        // ★ ギャラリーが開く度に最新のロアブック状態へ自動アップデート
        window.addEventListener('gic-gallery-opened', async () => {
            const charName = detectCharacterNameFromDOM()
                || document.getElementById('stj_char_name_display')?.textContent
                || window.SillyTavern?.getContext?.()?.name2
                || '';
            if (!charName) return;
            const nameEl = document.getElementById('stj_char_name_display');
            if (nameEl) nameEl.textContent = charName;
            try {
                if (typeof syncEditorWithLatestLorebook === 'function') {
                    await syncEditorWithLatestLorebook(charName);
                }
            } catch (_) { /* ignore */ }

            try {
                // ★ 表示同期による保存で PNG 出力を誘発しない
                window.StjAutoExport?.suppress('gallery-opened');
                try {
                    reconcileOrphanedKeywordImages(charName, { reloadForm: true, saveImmediate: false });
                    _stjRequestGalleryRefresh(charName, []);
                } finally {
                    window.StjAutoExport?.suppressFor(2000);
                    window.StjAutoExport?.resume('gallery-opened');
                }
            } catch (err) {
                console.warn('[STJ Editor] ギャラリー表示時のキーワード画像照合エラー:', err);
            }
        });

        // ★ LEXデータ更新や画像生成完了時にも一括JSONを自動出力
        window.addEventListener('lbe-lex-data-updated', () => {
            scheduleUnifiedBundleExport('', 800);
        });
        window.addEventListener('gic-image-generated-for-keyword', (e) => {
            const targetChar = e?.detail?.charName || '';
            scheduleUnifiedBundleExport(targetChar, 800);
        });
        
        syncLater(1500);
    }

    function retranslateStjUI() {
        if (!stjModalEl) return;

        // ★ ヘッダーのトグルボタン一括更新
        const headerButtons = [
            { id: 'stj_special_toggle', baseKey: 'stj.special.toggle_label', baseFb: 'デフォルト＆サムネ' },
            { id: 'stj_lora_toggle', baseKey: 'stj.header.lora', baseFb: 'LoRA' },
            { id: 'stj_test_toggle', baseKey: 'stj.header.title', baseFb: 'キーワードテスト' }
        ];

        headerButtons.forEach(btnInfo => {
            const btn = stjModalEl.querySelector(`#${btnInfo.id}`);
            if (!btn) return;
            const bodyId = btnInfo.id.replace('_toggle', '_body');
            const body = stjModalEl.querySelector(`#${bodyId}`);
            const expanded = body && body.style.display !== 'none';
            const baseText = _t(btnInfo.baseKey, btnInfo.baseFb);
            btn.textContent = baseText + (expanded ? ' ▲' : ' ▼');
        });

        const testInput = stjModalEl.querySelector('#stj_test_input');
        if (testInput) testInput.placeholder = _t('stj.header.test_placeholder', '試しに文章を入力してください（例：笑顔で挨拶する）...');

        const syntaxGuide = stjModalEl.querySelector('#stj_syntax_guide');
        if (syntaxGuide) syntaxGuide.innerHTML = buildSyntaxGuideHtml();

        const specials = stjModalEl.querySelectorAll('.stj-special-item');
        if (specials[0]) {
            const l = specials[0].querySelector('.stj-special-label');
            if (l) l.textContent = _t('stj.special.default_label', 'デフォルト表示');
            const ph = specials[0].querySelector('.stj-preview-text');
            if (ph) { ph.textContent = _t('stj.preview.default_placeholder', 'デフォルトメディアプレビュー'); ph.dataset.originalText = ph.textContent; }
        }
        if (specials[1]) {
            const l = specials[1].querySelector('.stj-special-label');
            if (l) l.textContent = _t('stj.special.thumbnail_label', 'サムネイル表示');
            const ph = specials[1].querySelector('.stj-preview-text');
            if (ph) { ph.textContent = _t('stj.preview.thumbnail_placeholder', 'サムネイルプレビュー'); ph.dataset.originalText = ph.textContent; }
        }

        const infoNote = stjModalEl.querySelector('.stj-info-note');
        if (infoNote) infoNote.textContent = _t('stj.info.click_hint', '※セルをクリックすると編集ウインドウが開きます');

        const infoTitle = stjModalEl.querySelector('.stj.info-guide > h4');
        if (infoTitle) infoTitle.textContent = _t('stj.info.title', '📖 操作方法');

        const infoItems = stjModalEl.querySelectorAll('.stj.info-guide .stj-guide-ops > li');
        const infoKeys = ['stj.info.op_click', 'stj.info.op_drag_gallery', 'stj.info.op_drag_cell', 'stj.info.op_hover_remove', 'stj.info.op_bulk_delete', 'stj.info.op_add_cell'];
        const infoFallbacks = [
            '<b>セルをクリック</b>：編集ウインドウが開きます',
            '<b>ギャラリーからドラッグ&ドロップ</b>：画像を追加できます',
            '<b>セルをドラッグ</b>：セルの位置を入れ替えられます',
            '<b>編集ウインドウでホバー</b>：各マスに ❌ ボタン → 登録解除',
            '<b>一括削除</b>：複数のセルをまとめて削除',
            '<b>セル追加</b>：新しいセルを追加',
        ];
        infoItems.forEach((li, i) => {
            if (i < infoKeys.length) li.innerHTML = _t(infoKeys[i], infoFallbacks[i]);
        });

        const cancelBtn = stjModalEl.querySelector('#stj_cancel_export');
        if (cancelBtn) cancelBtn.textContent = _t('stj.button.close', '終了');
        const addBtn = stjModalEl.querySelector('#stj_add_keyword');
        if (addBtn) {
            addBtn.textContent = _t('stj.button.new_entry', '新規');
            addBtn.title = _t('stj.button.new_entry_title', '新しいエントリを追加します');
        }
        const updateTreeBtn = stjModalEl.querySelector('#stj_update_tree');
        if (updateTreeBtn) {
            updateTreeBtn.textContent = _t('stj.button.update', '更新');
            updateTreeBtn.title = _t('stj.button.update_tree_title', 'JSONツリーのみを再読み込みします');
        }

        const firstPreview = stjModalEl.querySelector('.stj-keyword-item .stj-preview-text');
        if (firstPreview) {
            firstPreview.textContent = _t('stj.preview.placeholder', 'プレビュー');
            firstPreview.dataset.originalText = firstPreview.textContent;
        }

        if (confirmDialogEl) {
            const yes = confirmDialogEl.querySelector('.stj-confirm-yes');
            if (yes) yes.textContent = _t('stj.confirm.yes', 'はい');
            const no = confirmDialogEl.querySelector('.stj-confirm-no');
            if (no) no.textContent = _t('stj.confirm.no', 'いいえ');
        }

        if (currentCellModal) {
            const a = currentCellModal.querySelector('.stj-cell-modal-apply');
            if (a) a.textContent = _t('stj.cell_modal.apply', '決定');
            const c = currentCellModal.querySelector('.stj-cell-modal-cancel');
            if (c) c.textContent = _t('stj.cell_modal.cancel', 'キャンセル');
            const kw = currentCellModal.querySelector('.stj-cell-modal-keyword');
            if (kw) kw.placeholder = _t('stj.cell_modal.keyword_placeholder', 'キーワード');
        }

        try { runLiveTest(); } catch (e) { /* ignore */ }
    }

    // ===== Panning functionality =====
    let _stjPanningState = null;

    function _stjStartPanning(e) {
        if (e.target.closest('.stj-keyword-item, .stj-special-item, .stj-tree-horizontal-scrollbar')) return;
        if (e.button !== 0) return;

        const container = document.getElementById('stj_keywords_container');
        if (!container || !container.classList.contains('stj-tree-mode')) return;

        const parentScrollContainer = container.parentElement;
        const verticalScrollContainer = parentScrollContainer &&
            parentScrollContainer.scrollHeight > parentScrollContainer.clientHeight
            ? parentScrollContainer
            : container;

        _stjPanningState = {
            startX: e.clientX,
            startY: e.clientY,
            startScrollLeft: container.scrollLeft,
            startScrollTop: verticalScrollContainer.scrollTop,
            horizontalScrollContainer: container,
            verticalScrollContainer
        };

        container.style.cursor = 'grabbing';
        e.preventDefault();
        e.stopPropagation();
    }

    function _stjPan(e) {
        if (!_stjPanningState) return;

        const dx = e.clientX - _stjPanningState.startX;
        const dy = e.clientY - _stjPanningState.startY;

        const horizontalScrollContainer = _stjPanningState.horizontalScrollContainer;
        const verticalScrollContainer = _stjPanningState.verticalScrollContainer;
        if (horizontalScrollContainer) {
            horizontalScrollContainer.scrollLeft = _stjPanningState.startScrollLeft - dx;
        }
        if (verticalScrollContainer) {
            verticalScrollContainer.scrollTop = _stjPanningState.startScrollTop - dy;
        }

        e.preventDefault();
        e.stopPropagation();
    }

    function _stjEndPanning(e) {
        if (!_stjPanningState) return;

        const container = document.getElementById('stj_keywords_container');
        if (container) {
            container.style.cursor = 'grab';
        }
        _stjPanningState = null;
        e.preventDefault();
        e.stopPropagation();
    }

    function setupPanningHandlers() {
        if (window.__stjPanningHandlersInstalled) return;
        window.__stjPanningHandlersInstalled = true;

        const container = document.getElementById('stj_keywords_container');
        if (!container) {
            setTimeout(setupPanningHandlers, 500);
            return;
        }

        container.addEventListener('mousedown', _stjStartPanning, { passive: false });
        document.addEventListener('mousemove', _stjPan, { passive: false });
        document.addEventListener('mouseup', _stjEndPanning, { passive: false });
        document.addEventListener('mouseleave', _stjEndPanning, { passive: false });

        container.style.cursor = 'grab';
    }    
    
    function initStjEditor() {
        const context = getSTContext();
        if (!context) { setTimeout(initStjEditor, 500); return; }

        if (!stjModalEl || !document.body.contains(stjModalEl)) {
            createExportModal();
        }

        // ★ 追加: 起動直後に全データソースをクリーニング
        setTimeout(async () => {
            try {
                const charName = detectCharacterNameFromDOM();
                if (charName) {
                    await forceCleanAllDataSourcesOnLoad(charName);
                }
            } catch (e) {
                console.warn('[STJ Editor] 起動時クリーニングエラー:', e);
            }
        }, 2000);
        
        function applyGalleryBackgroundOverride() {
            if (!document.getElementById('stj-gallery-bg-override-style')) {
                const style = document.createElement('style');
                style.id = 'stj-gallery-bg-override-style';
                style.textContent = `
                    #gallery.draggable.no-scrollbar,
                    #gallery[forchar="gallery"] {
                        background-color: #333 !important;
                    }
                `;
                document.head.appendChild(style);
            }
        
            const galleryEl = document.getElementById('gallery');
            if (galleryEl && galleryEl.style.backgroundColor !== 'rgb(34, 34, 34)') {
                galleryEl.style.setProperty('background-color', '#333', 'important');
            }
        }
        
        if (!window.__stjGalleryBgWatcherInstalled) {
            window.__stjGalleryBgWatcherInstalled = true;
        
            applyGalleryBackgroundOverride();
        
            const observer = new MutationObserver(() => {
                applyGalleryBackgroundOverride();
            });
            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'data-gic-style-observed'],
            });
        
            window.addEventListener('gic-gallery-opened', () => {
                applyGalleryBackgroundOverride();
            });
        }

        setupImageDeletedListener();
        setupLorebookEntryWatcher();
        setupPanningHandlers();
        _stjInstallPanningHandlers();  // ★ パンニング機能を初期化

        try {
            if (window.ExpI18n?.onLanguageChange) {
                window.ExpI18n.onLanguageChange(() => {
                    try { retranslateStjUI(); } catch (e) { /* ignore */ }
                });
            }
        } catch (e) { /* ignore */ }
        
        window.STJEditor = {
            open: function () {
                try { openExportModal(); return true; }
                catch (e) { console.warn('[STJ Editor] open エラー:', e); return false; }
            },
            close: function (opts) {
                try { closeExportModal(opts || {}); return true; }
                catch (e) { console.warn('[STJ Editor] close エラー:', e); return false; }
            },
            isOpen: function () {
                return !!(stjModalEl && stjModalEl.style.display === 'block');
            },
            // ★ 追加: サーバーの worldinfo と ST 内部キャッシュを同期
            forceSyncCache: async function (worldName) {
                const targetWorld = worldName || getCharacterWorldInfoName();
                if (!targetWorld) return { ok: false, reason: 'no_world' };
                return await _forceSyncSTCacheWithServer(targetWorld);
            },
            forceCleanAllDataSourcesOnLoad: forceCleanAllDataSourcesOnLoad,
            getExplicitlyDeletedKeys: function() {
                return typeof _explicitlyDeletedKeys !== 'undefined' ? _explicitlyDeletedKeys : new Set();
            },
            // ★ 追加: 削除済み UID の記録ヘルパー
            recordDeletedEntry: function (worldName, uid, comment = '') {
                if (typeof stjRecordDeletedEntry === 'function') {
                    stjRecordDeletedEntry(worldName, uid, comment);
                }
            },
            exportUnifiedBundleJson: (opts) => exportUnifiedBundleJson(opts),
            buildCleanExportCharacter: (char) => buildCleanExportCharacter(char),
            cleanMissingFiles: async function (targetCharName) {
                const charName = targetCharName
                    || document.getElementById('stj_char_name_display')?.textContent
                    || '';
                if (!charName) return { ok: false, message: 'no charName' };
                try {
                    const ctx = getSTContext();
                    let char = null;
                    if (ctx?.characters?.[ctx?.characterId]?.name === charName) {
                        char = ctx.characters[ctx.characterId];
                    }
                    if (!char && ctx?.character?.name === charName) char = ctx.character;
                    if (!char && Array.isArray(ctx?.characters)) {
                        char = ctx.characters.find(c => c?.name === charName);
                    }
                    const ext = char?.data?.extensions?.image_display_extension;
                    if (!ext || typeof ext !== 'object') {
                        return { ok: false, message: 'no data' };
                    }
                    const before = Object.keys(ext).length;
                    const cleaned = await cleanMissingImageFiles(ext, charName);
                    const after = Object.keys(cleaned).length;
                    return {
                        ok: true,
                        charName,
                        before,
                        after,
                        removed: before - after,
                    };
                } catch (e) {
                    return { ok: false, error: String(e) };
                }
            },

            runLiveTest: () => {
                try {
                    if (typeof runLiveTest === 'function') {
                        runLiveTest();
                    }
                } catch (error) {
                    console.warn('[STJ Editor] runLiveTest error:', error);
                }
            },

            stjScheduleTreeLayout: () => {
                try {
                    if (typeof stjScheduleTreeLayout === 'function') {
                        stjScheduleTreeLayout();
                    }
                } catch (error) {
                    console.warn('[STJ Editor] stjScheduleTreeLayout error:', error);
                }
            },

            detectCharacterNameFromDOM: () => {
                try {
                    if (typeof detectCharacterNameFromDOM === 'function') {
                        return detectCharacterNameFromDOM();
                    }
                } catch (error) {
                    console.warn('[STJ Editor] detectCharacterNameFromDOM error:', error);
                }

                return null;
            },

            syncEditorWithLatestLorebook: async (charName) => {
                try {
                    if (typeof syncEditorWithLatestLorebook === 'function') {
                        return await syncEditorWithLatestLorebook(charName);
                    }
                } catch (error) {
                    console.warn('[STJ Editor] syncEditorWithLatestLorebook error:', error);
                }

                return false;
            },

            reconcileOrphanedKeywordImages: function (targetCharName, options = {}) {
                try {
                    if (typeof reconcileOrphanedKeywordImages === 'function') {
                        return reconcileOrphanedKeywordImages(targetCharName, options);
                    }
                    return { detachedKeys: [], detachedFiles: [] };
                } catch (error) {
                    console.warn('[STJ Editor] reconcileOrphanedKeywordImages error:', error);
                    return { detachedKeys: [], detachedFiles: [] };
                }
            },
            restoreAllKeys: async function () {
                const charName = detectCharacterNameFromDOM();
                if (!charName) return { ok: false, message: 'no charName' };

                try {
                    const ctx = getSTContext();
                    const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
                    if (!char || char.name !== charName) {
                        return { ok: false, message: 'char mismatch' };
                    }

                    const imageMap = getCurrentImageMapFromCharData(charName) || {};

                    _invalidateDiskScanCache(charName);
                    const restoreData = await _restoreImageMapUnified(charName);

                    if (Object.keys(restoreData).length === 0) {
                        return { ok: false, message: 'no restore data (bag_state/disk both empty)' };
                    }

                    const restoredKeys = [];
                    const detail = {};
                    for (const [k, v] of Object.entries(restoreData)) {
                        const cur = imageMap[k];
                        if (_isEmptyImageValue(cur)) {
                            imageMap[k] = v;
                            restoredKeys.push(k);
                            detail[k] = _countImageFiles(v);
                        }
                    }

                    if (restoredKeys.length === 0) {
                        return {
                            ok: true, restored: 0,
                            message: 'no empty keys to restore',
                            availableKeys: Object.keys(restoreData),
                        };
                    }

                    saveImageMapToCharData(charName, imageMap);

                    if (stjModalEl && stjModalEl.style.display === 'block') {
                        populateFormFromImageMap(imageMap);
                        autoSave({ immediate: true });
                    }

                    return {
                        ok: true,
                        restored: restoredKeys.length,
                        keys: restoredKeys,
                        detail,
                        charName,
                    };
                } catch (e) {
                    return { ok: false, error: String(e) };
                }
            },
        };
    }
    $(document).ready(() => { initStjEditor(); });
})();

// ============================================================
// ★ 削除済みエントリ UID 記録 + 保存時フィルタ（コメント正規化版）
// ============================================================
const _stjDeletedRecords = new Map(); // worldName -> Map(uid -> { comment, deletedAt })
const STJ_DELETED_TTL_MS = 10 * 60 * 1000;  // 10分

function _stjNormalizeComment(s) {
    if (typeof s !== 'string') return '';
    return s.trim()
        .replace(/\s*[（(](?:常時有効|無効|Constant|Disabled)[）)]\s*$/i, '')
        .trim();
}

function stjRecordDeletedEntry(worldName, uid, comment) {
    if (!worldName || uid === null || uid === undefined) return;
    if (!_stjDeletedRecords.has(worldName)) _stjDeletedRecords.set(worldName, new Map());
    _stjDeletedRecords.get(worldName).set(String(uid), {
        comment: String(comment || ''),
        deletedAt: Date.now(),
    });
    console.log(`[STJ Editor] 📌 削除記録: world="${worldName}", uid=${uid}, comment="${comment || ''}"`);
}

function _stjCleanupDeletedRecords() {
    const now = Date.now();
    for (const [world, map] of _stjDeletedRecords) {
        for (const [uid, rec] of map) {
            if (now - rec.deletedAt > STJ_DELETED_TTL_MS) map.delete(uid);
        }
        if (map.size === 0) _stjDeletedRecords.delete(world);
    }
}

(function installStjWorldInfoEditInterceptor() {
    if (window.__stjEditInterceptorInstalled) return;
    window.__stjEditInterceptorInstalled = true;

    const _origFetch = window.fetch;
    window.fetch = async function(url, opts) {
        if (typeof url === 'string'
            && url.includes('/api/worldinfo/edit')
            && opts
            && (opts.method || 'GET').toUpperCase() === 'POST'
            && opts.body) {
            try {
                _stjCleanupDeletedRecords();
                const parsed = JSON.parse(opts.body);
                const worldName = parsed?.name;
                const entries = parsed?.data?.entries;
                const recs = worldName ? _stjDeletedRecords.get(worldName) : null;

                if (recs && recs.size > 0 && entries && typeof entries === 'object') {
                    let stripped = 0;
                    const kept = [];
                    for (const k of Object.keys(entries)) {
                        const uid = String(entries[k]?.uid ?? k);
                        const comment = String(entries[k]?.comment ?? '');
                        const rec = recs.get(uid);
                        if (!rec) continue;

                        const normRec = _stjNormalizeComment(rec.comment);
                        const normCur = _stjNormalizeComment(comment);

                        // ★ 正規化後に一致 → 削除済みエントリの復活と判定して除去
                        if (normRec === normCur) {
                            delete entries[k];
                            stripped++;
                            continue;
                        }
                        // 本当に別のエントリ（コメントが全く違う）→ 記録クリア
                        recs.delete(uid);
                        kept.push(uid);
                    }
                    if (stripped > 0) {
                        opts = { ...opts, body: JSON.stringify(parsed) };
                        console.log(
                            `[STJ Editor] 🛡️ 保存前フィルタ: 削除済みエントリ ${stripped} 件を除去 ` +
                            `(残レコード: ${recs.size}件${kept.length ? ', 再利用許可: ' + kept.join(',') : ''})`
                        );
                    }
                }
            } catch (e) { /* パース不能な body は素通し */ }
        }
        return _origFetch.call(this, url, opts);
    };
    console.log('[STJ Editor] 🛡️ worldinfo/edit インターセプタを設置しました');
})();

// ============================================================
// ★ 新規エントリボタン: 自己完結型クリック処理（修正版）
// ============================================================
(function installStjNewEntryButtonHandler() {
    if (window.__stjNewEntryButtonHandlerInstalled) return;
    window.__stjNewEntryButtonHandlerInstalled = true;

    function resolveNewEntryCreatingText() {
        try {
            if (typeof _t === 'function') {
                return _t('stj.toast.newentrycreating', '新規エントリ作成中…');
            }
            if (typeof window._t === 'function') {
                return window._t('stj.toast.newentrycreating', '新規エントリ作成中…');
            }
            if (typeof window.i18n?.t === 'function') {
                return window.i18n.t('stj.toast.newentrycreating') || '新規エントリ作成中…';
            }
        } catch (_) {
            // フォールバックへ進む
        }
        return '新規エントリ作成中…';
    }
    
    function showCreatingOverlay() {
        hideCreatingOverlay();
    
        const overlay = document.createElement('div');
        overlay.id = 'stj-new-entry-creating-overlay';
        overlay.textContent = resolveNewEntryCreatingText();
    
        Object.assign(overlay.style, {
            position: 'fixed',
            left: '50%',
            bottom: 'calc(var(--exp-scale, 1) * 140px)',
            transform: 'translateX(-50%)',
            zIndex: '30000',
            padding: '20px 36px',
            minWidth: 'calc(var(--exp-scale, 1) * 420px)',
            textAlign: 'center',
            borderRadius: '16px',
            background: 'rgba(20, 20, 20, 0.95)',
            color: '#fff',
            fontSize: 'calc(var(--exp-scale, 1) * 28px)',
            fontWeight: '800',
            lineHeight: '1.3',
            letterSpacing: '0.02em',
            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
            border: '2px solid rgba(255, 255, 255, 0.25)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
        });
    
        document.body.appendChild(overlay);
    }

    function hideCreatingOverlay() {
        document.getElementById('stj-new-entry-creating-overlay')?.remove();
    }

    function isDialogOpen() {
        return !!(
            document.querySelector('.stj-cell-modal.visible') ||
            document.body.classList.contains('stj-cell-modal-active')
        );
    }

    // ★ 修正: 正しい ID (#stj_keywords_container) を参照
    function getCells() {
        return Array.from(
            document.querySelectorAll('#stj_keywords_container > .stj-keyword-item')
        );
    }

    function readCellUid(cell) {
        if (!cell) return '';
        const val = cell.getAttribute('data-entry-uid');
        return val ? String(val).trim() : '';
    }

    function resolveActiveWorldName() {
        return (
            window.LorebookExpansion?.getChoicesWorldName?.() ||
            window.LorebookExpansion?.getCurrentWorldName?.() ||
            document.querySelector('#world_editor_select')?.selectedOptions?.[0]?.value ||
            document.querySelector('#world_info')?.selectedOptions?.[0]?.value ||
            ''
        ).trim();
    }

    function requestLorebookSync(worldName) {
        try {
            const context = window.SillyTavern?.getContext?.();
            const eventSource = context?.eventSource;
            const eventTypes = context?.eventTypes;
            if (!eventSource || !eventTypes?.WORLDINFO_UPDATED) return;

            eventSource.emit(eventTypes.WORLDINFO_UPDATED, worldName || null, null);
        } catch (err) {
            console.warn('[STJ Editor] WORLDINFO_UPDATED 送信に失敗:', err);
        }
    }

    function resolveNewEntryFailedText() {
        try {
            if (typeof _t === 'function') {
                return _t('stj.toast.newentryfailed', '新規エントリの作成に失敗しました');
            }
            if (typeof window._t === 'function') {
                return window._t('stj.toast.newentryfailed', '新規エントリの作成に失敗しました');
            }
            if (typeof window.i18n?.t === 'function') {
                return window.i18n.t('stj.toast.newentryfailed') || '新規エントリの作成に失敗しました';
            }
        } catch (_) {
            // フォールバックへ進む
        }
        return '新規エントリの作成に失敗しました';
    }
    
    async function waitForNewCell(beforeUids, beforeCount, worldName = '', charName = '', timeoutMs = 8000) {
        const startedAt = Date.now();
    
        while (Date.now() - startedAt < timeoutMs) {
            if (charName && typeof syncEditorWithLatestLorebook === 'function') {
                try {
                    await syncEditorWithLatestLorebook(charName);
                } catch (_) { /* ignore */ }
            }
            
            const cells = getCells();
            const hasNewUid = cells.some(cell => {
                const uid = readCellUid(cell);
                return uid && !beforeUids.has(uid);
            });
    
            if (hasNewUid || cells.length > beforeCount) {
                return true;
            }
    
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    
        return false;
    }

    async function handleNewEntryClick(button) {
        if (button.dataset.creating === '1' || window.__stjCreatingNewEntry) return;
    
        if (isDialogOpen()) {
            console.warn('[STJ Editor] セルモーダルが開いているため新規エントリ作成を中止しました');
            return;
        }
    
        const worldName = resolveActiveWorldName();
        const charName =
            document.getElementById('stj_char_name_display')?.textContent?.trim() ||
            detectCharacterNameFromDOM() ||
            '';
    
        window.__stjCreatingNewEntry = true;
        button.disabled = true;
        button.dataset.creating = '1';
        window.showStjProcessLockOverlay?.(resolveNewEntryCreatingText());
    
        try {
            if (typeof flushAutoSave === 'function') {
                flushAutoSave();
            }
            const beforeCells = getCells();
            const beforeUids = new Set(beforeCells.map(readCellUid).filter(Boolean));
            const beforeCount = beforeCells.length;
    
            const newEntryBtn = document.getElementById('world_popup_new');
            if (!newEntryBtn) {
                throw new Error('world_popup_new ボタンが見つかりません');
            }
            try {
                if (worldName && typeof window.STJEditor?.forceSyncCache === 'function') {
                    await window.STJEditor.forceSyncCache(worldName);
                    await new Promise((resolve) => setTimeout(resolve, 300));
                }
            } catch (error) {
                console.warn('[STJ Editor] 新規エントリ作成前の同期エラー:', error);
            }
            newEntryBtn.click();
    
            const appeared = await waitForNewCell(
                beforeUids,
                beforeCount,
                worldName,
                charName,
                8000
            );
    
            if (!appeared && charName && typeof syncEditorWithLatestLorebook === 'function') {
                await syncEditorWithLatestLorebook(charName).catch(() => {});
            }
    
            const editor = document.getElementById('stj_export_modal');
            if (editor && editor.style.display === 'block') {
                if (typeof runLiveTest === 'function') runLiveTest();
                if (typeof _stjScheduleTreeLayout === 'function') _stjScheduleTreeLayout();
            }
        } catch (err) {
            console.error('[STJ Editor] 新規エントリ作成エラー:', err);
            showError(resolveNewEntryFailedText());
        } finally {
            window.hideStjProcessLockOverlay?.();
            delete button.dataset.creating;
            button.disabled = false;
            window.__stjCreatingNewEntry = false;
        }
    }

    function refreshEditorAfterChoiceChange(charName) {
        const targetChar =
            charName ||
            document.getElementById('stj_char_name_display')?.textContent?.trim() ||
            detectCharacterNameFromDOM() ||
            '';
    
        if (targetChar && typeof syncEditorWithLatestLorebook === 'function') {
            Promise.resolve(syncEditorWithLatestLorebook(targetChar)).catch(() => {});
        }
        const editor = document.getElementById('stj_export_modal');
        if (editor && editor.style.display === 'block') {
            if (typeof runLiveTest === 'function') runLiveTest();
            if (typeof _stjScheduleTreeLayout === 'function') _stjScheduleTreeLayout();
        }
    }
    
    function showError(message) {
        try {
            if (window.GicApi?.showBottomToast) {
                window.GicApi.showBottomToast(message, '', 'error');
            } else if (window.toastr?.error) {
                window.toastr.error(message);
            }
        } catch (err) {
            console.warn('[STJ Editor] エラートースト表示に失敗:', err);
        }
    }

    document.addEventListener('click', (event) => {
        const button = event.target?.closest?.('#stj_add_keyword');
        if (!button) return;

        event.preventDefault();
        event.stopImmediatePropagation();

        handleNewEntryClick(button);
    }, true);

    let _stjBranchLockTimer = null;
    let _stjBranchLockActive = false;

    function _stjWaitForBranchTreeRender(timeoutMs = 5000) {
        return new Promise((resolve) => {
            const container = document.getElementById('stj_keywords_container');
            if (!container) {
                resolve(false);
                return;
            }

            const startedAt = Date.now();
            let done = false;
            let observer = null;
            let pollId = null;
            let timerId = null;

            const finish = (ok) => {
                if (done) return;
                done = true;
                if (observer) {
                    try { observer.disconnect(); } catch (_) {}
                }
                if (pollId) clearInterval(pollId);
                if (timerId) clearTimeout(timerId);
                resolve(ok);
            };

            const hasRenderedConnections = () => {
                try {
                    const inFlight =
                        (typeof _stjTreeLayoutInFlight !== 'undefined' && Boolean(_stjTreeLayoutInFlight)) ||
                        Boolean(window._stjTreeLayoutInFlight);
                    const pending =
                        (typeof _stjTreeLayoutPending !== 'undefined' && Boolean(_stjTreeLayoutPending)) ||
                        Boolean(window._stjTreeLayoutPending);
                    const timer =
                        (typeof _stjTreeLayoutTimer !== 'undefined' && Boolean(_stjTreeLayoutTimer)) ||
                        Boolean(window._stjTreeLayoutTimer);

                    if (inFlight || pending || timer) {
                        return false;
                    }
                    const svg = container.querySelector(':scope > .stj-tree-svg');
                    if (!svg) return false;
                    const paths = svg.querySelectorAll('path');
                    const lines = svg.querySelectorAll('.stj-reverse-connection-line');
                    return paths.length > 0 || lines.length > 0;
                } catch (_) {
                    return true;
                }
            };

            if (hasRenderedConnections()) {
                finish(true);
                return;
            }

            observer = new MutationObserver(() => {
                if (hasRenderedConnections()) finish(true);
            });
            observer.observe(container, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'd', 'points'],
            });

            pollId = setInterval(() => {
                if (hasRenderedConnections()) finish(true);
            }, 60);

            timerId = setTimeout(() => {
                finish(hasRenderedConnections());
            }, timeoutMs);

            if (Date.now() - startedAt >= timeoutMs) {
                finish(false);
            }
        });
    }

    async function handleStjBranchConfirmed() {
        if (_stjBranchLockTimer) {
            clearTimeout(_stjBranchLockTimer);
            _stjBranchLockTimer = null;
        }
        if (!_stjBranchLockActive) {
            _stjBranchLockActive = true;
            window.showStjProcessLockOverlay?.(
                typeof _t === 'function'
                    ? _t('stj.toast.branchcreating', '分岐エントリ作成・ツリー反映中…')
                    : '分岐エントリ作成・ツリー反映中…'
            );
        }

        const safetyTimer = setTimeout(() => {
            stopStjBranchProcessLock();
        }, 8000);
        
        try {
            const charName =
                document.getElementById('stj_char_name_display')?.textContent?.trim() ||
                detectCharacterNameFromDOM() ||
                '';
 
            if (typeof flushAutoSave === 'function') {
                try { flushAutoSave(); } catch (_) {}
            }

            if (charName && typeof syncEditorWithLatestLorebook === 'function') {
                await syncEditorWithLatestLorebook(charName).catch(() => {});
            }
 
            if (typeof _stjApplyTreeLayout === 'function') {
                await _stjApplyTreeLayout().catch(() => {});
            } else if (typeof _stjScheduleTreeLayout === 'function') {
                _stjScheduleTreeLayout();
            }

            await _stjWaitForBranchTreeRender(5000);

            const callRefreshPreviews = () => {
                if (typeof refreshAllCellPreviews === 'function') {
                    refreshAllCellPreviews(0);
                } else if (typeof window.refreshAllCellPreviews === 'function') {
                    window.refreshAllCellPreviews(0);
                } else if (typeof window.STJEditor?.refreshAllCellPreviews === 'function') {
                    window.STJEditor.refreshAllCellPreviews(0);
                } else if (typeof updateCellPreview === 'function') {
                    document
                        .querySelectorAll('#stj_export_modal .stj-keyword-item, #stj_export_modal .stj-special-item, #stj_export_modal .stj-standalone-cell-item')
                        .forEach((cell) => {
                            try { updateCellPreview(cell); } catch (_) {}
                        });
                }
            };

            callRefreshPreviews();
            await new Promise((resolve) => setTimeout(resolve, 250));
            callRefreshPreviews();
 
            if (typeof runLiveTest === 'function') runLiveTest();
            await new Promise((resolve) => {
                _stjBranchLockTimer = setTimeout(() => {
                    _stjBranchLockTimer = null;
                    resolve();
                }, 200);
            });
        } finally {
            clearTimeout(safetyTimer);
            stopStjBranchProcessLock();
        }
    }

    function startStjBranchProcessLock() {
        if (_stjBranchLockActive) return;
        _stjBranchLockActive = true;
        window.showStjProcessLockOverlay?.(
            typeof _t === 'function'
                ? _t('stj.toast.branchcreating', '分岐エントリ作成・ツリー反映中…')
                : '分岐エントリ作成・ツリー反映中…'
        );
    }

    function stopStjBranchProcessLock() {
        if (_stjBranchLockTimer) {
            clearTimeout(_stjBranchLockTimer);
            _stjBranchLockTimer = null;
        }
        if (!_stjBranchLockActive) return;
        _stjBranchLockActive = false;
        window.hideStjProcessLockOverlay?.();
    }

    window.startStjBranchProcessLock = startStjBranchProcessLock;
    window.stopStjBranchProcessLock = stopStjBranchProcessLock;
    
    // 分岐追加ダイアログの「はい」ボタン／確定操作をキャプチャして即座に暗転開始
    document.addEventListener('click', (e) => {
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;

        const branchDialog = target.closest(
            '#stj_branch_input_dialog, #stj_branch_dialog, .stj-branch-dialog, [data-stj-branch-modal]'
        );
        if (!branchDialog) return;

        const yesBtn = target.closest(
            '#stj_branch_confirm_yes, .stj-branch-confirm-yes, [data-stj-branch-confirm="yes"]'
        );
        const isConfirmLikeButton =
            target.closest('button, [role="button"]') &&
            /はい|決定|作成|追加|ok|confirm/i.test((target.textContent || '').trim());

        if (!yesBtn && !isConfirmLikeButton) return;
        startStjBranchProcessLock();
    }, true);

    // ダイアログ内で Enter キー確定された場合も暗転開始
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;
        const branchDialog = target.closest(
            '#stj_branch_input_dialog, #stj_branch_dialog, .stj-branch-dialog, [data-stj-branch-modal]'
        );
        if (!branchDialog) return;
        startStjBranchProcessLock();
    }, true);

    window.addEventListener(
        'stj-cell-menu-branch-confirmed',
        () => {
            handleStjBranchConfirmed();
        }
    );    
    

    (function installImageMappingRenameGuard() {
        if (window.__stjImageRenameGuardInstalled) return;
        window.__stjImageRenameGuardInstalled = true;

        const splitKeys = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

        document.addEventListener('focusin', (e) => {
            const input = e.target?.closest?.('textarea[name="comment"], input[name="comment"]');
            if (!input) return;
            const entryEl = input.closest('.world_entry');
            const keyInput = entryEl?.querySelector?.('textarea[name="key"], input[name="key"]');
            input.dataset.stjOldComment = input.value;
            input.dataset.stjOldKeys = keyInput?.value || '';
        }, true);

        document.addEventListener('change', (e) => {
            const input = e.target?.closest?.('textarea[name="comment"], input[name="comment"]');
            if (!input) return;

            const oldComment = String(input.dataset.stjOldComment || '').trim();
            const newComment = String(input.value || '').trim();
            if (!oldComment || !newComment || oldComment === newComment) {
                input.dataset.stjOldComment = newComment;
                return;
            }

            const entryEl = input.closest('.world_entry');
            const keyInput = entryEl?.querySelector?.('textarea[name="key"], input[name="key"]');
            const oldKeys = [oldComment, ...splitKeys(input.dataset.stjOldKeys)];
            const newKeys = [newComment, ...splitKeys(keyInput?.value)];

            try {
                const ctx = window.SillyTavern?.getContext?.();
                const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
                const ext = char?.data?.extensions?.image_display_extension;

                if (ext && typeof ext === 'object') {
                    let changed = false;
                    for (const oldKey of Array.from(new Set(oldKeys))) {
                        if (!Object.prototype.hasOwnProperty.call(ext, oldKey)) continue;
                        const target = newKeys.find((k) => !ext[k]) || newComment;
                        if (target && target !== oldKey && !ext[target]) {
                            ext[target] = ext[oldKey];
                            delete ext[oldKey];
                            changed = true;
                        }
                    }

                    if (changed) {
                        window.__stjRecentImageRenames =
                            window.__stjRecentImageRenames || new Map();
                        for (const key of newKeys) {
                            window.__stjRecentImageRenames.set(String(key), Date.now());
                        }
                        window.ImageDisplayTombstones?.unmarkDeleted?.(
                            char?.name, [...oldKeys, ...newKeys]
                        );
                        window.CharStore?.saveCharacterExtension?.(
                            'image_display_extension', ext, { immediate: true, replace: true }
                        );
                        window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                            detail: { charName: char?.name, imageMap: ext }
                        }));
                    }
                }
            } catch (err) {
                console.warn('[STJ Editor] 画像マッピング改名追従エラー:', err);
            }

            input.dataset.stjOldComment = newComment;
            input.dataset.stjOldKeys = keyInput?.value || '';
        }, true);
    })();

})();
