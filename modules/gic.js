// gic.js
import './i18n.js';
import './comfy_boot.js';
import './gic_lorebook.js';
import { eventSource, event_types, saveChat, printMessages, getRequestHeaders } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';

console.log('[GIC] モジュールロード開始');
let GIC_SELECTED_KEYWORD_FILTER = 'ALL';
let _gicPreserveStjEditor = false;

function _gicBeginPreserveStjEditor() {
    _gicPreserveStjEditor = true;
    console.log('[GIC] 🛡️ STJEditor 保護開始');
}

function _gicEndPreserveStjEditor() {
    _gicPreserveStjEditor = false;
    console.log('[GIC] 🛡️ STJEditor 保護解除');
}

function _gicKwFilterLabel(value) {
    if (value === 'ALL') return 'ALL';
    if (value === 'NO-KEY') return 'NO-KEY';
    if (value.startsWith('KEY:')) {
        const kw = value.slice(4);
        return kw.length > 10 ? kw.substring(0, 9) + '…' : kw;
    }
    return value;
}

function _gicCollectKeywords() {
    const keywords = new Set();
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        const ext = char?.data?.extensions?.image_display_extension;
        if (ext && typeof ext === 'object') {
            for (const key of Object.keys(ext)) {
                if (key !== 'default' && key !== 'thumbnail') keywords.add(key);
            }
        }
    } catch (e) { /* ignore */ }
    return Array.from(keywords).sort();
}

// ============================================================
// ★ ロアブック取得ヘルパー（gic.js 単独で /api/worldinfo/get を叩く）
//   window.world_info は gic.js のスコープから参照できないため、
//   stj_editor.js と同等の fetch ロジックをここに実装する。
// ============================================================
function _gicResolveWorldName() {
    try {
        // 1. LorebookExpansion の getChoicesWorldName を優先
        if (window.LorebookExpansion?.getChoicesWorldName) {
            const wiName = window.LorebookExpansion.getChoicesWorldName();
            if (wiName) return wiName;
        }
        // 2. ST Context から直接取得
        const ctx = typeof getSTContext === 'function' ? getSTContext() : window.SillyTavern?.getContext?.();
        if (ctx) {
            const char = ctx.characters?.[ctx.characterId] || ctx.character;
            if (char) {
                const fromExt = char.data?.extensions?.world;
                if (fromExt && typeof fromExt === 'string' && fromExt.trim()) return fromExt.trim();
                const fromData = char.data?.world;
                if (fromData && typeof fromData === 'string' && fromData.trim()) return fromData.trim();
            }
        }
        // 3. LorebookExpansion の getCurrentWorldName
        if (window.LorebookExpansion?.getCurrentWorldName) {
            const currentWi = window.LorebookExpansion.getCurrentWorldName();
            if (currentWi) return currentWi;
        }
    } catch (e) { /* ignore */ }
    return null;
}

async function _gicLoadWorldInfoEntriesForFilter() {
    const worldName = _gicResolveWorldName();
    if (!worldName) {
        console.warn('[GIC] ⚠️ _gicLoadWorldInfoEntriesForFilter: worldName が解決できません');
        return null;
    }
    
    // 1. /api/worldinfo/get を直接 fetch（最優先・サーバー最新）
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            const ctx = typeof getSTContext === 'function' ? getSTContext() : window.SillyTavern?.getContext?.();
            const headers = (ctx && typeof ctx.getRequestHeaders === 'function')
                ? ctx.getRequestHeaders()
                : { 'Content-Type': 'application/json' };
            const resp = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name: worldName }),
                cache: 'no-store',
            });
            if (resp.ok) {
                const data = await resp.json();
                if (data && data.entries && Object.keys(data.entries).length > 0) {
                    //console.log(`[GIC] ✅ ロアブック直接取得成功: "${worldName}" (${Object.keys(data.entries).length} 件)`);
                    return data.entries;
                }
            }
        } catch (err) {
            console.warn(`[GIC] ⚠️ ロアブック直接取得 試行${attempt}/2 例外:`, err);
        }
        if (attempt < 2) await new Promise(r => setTimeout(r, 100));
    }
    
    // 2. フォールバック: LorebookExpansion のキャッシュ
    try {
        if (window.LorebookExpansion?.loadWorldInfoEntriesByName) {
            const entries = await window.LorebookExpansion.loadWorldInfoEntriesByName(worldName);
            if (entries && typeof entries === 'object' && Object.keys(entries).length > 0) {
                console.log(`[GIC] ✅ LorebookExpansion キャッシュから取得: ${Object.keys(entries).length} 件`);
                return entries;
            }
        }
    } catch (err) { /* ignore */ }
    
    console.warn(`[GIC] ❌ ロアブック "${worldName}" を全経路で取得できませんでした`);
    return null;
}

async function purgeOrphanedKeywordsBeforeDropdown() {
    try {
        const charName = document.getElementById('stj_char_name_display')?.textContent?.trim() || 
                         (typeof detectCharacterNameFromDOM === 'function' ? detectCharacterNameFromDOM() : '');
        if (!charName) {
            console.warn('[GIC] purgeOrphanedKeywordsBeforeDropdown: charName が解決できません');
            return;
        }

        // ★ 新しいヘルパーでロアブックエントリを直接取得
        const entries = await _gicLoadWorldInfoEntriesForFilter();
        if (!entries || typeof entries !== 'object') {
            console.warn('[GIC] purgeOrphanedKeywordsBeforeDropdown: ロアブック取得失敗。削除をスキップします。');
            return;
        }

        // 有効キーワード集合を構築
        const validKeywords = new Set();
        const entryList = Array.isArray(entries) ? entries : Object.values(entries);
        for (const entry of entryList) {
            if (!entry || typeof entry !== 'object') continue;
            const comment = String(entry.comment || '').trim();
            if (comment) validKeywords.add(comment);
            
            const keys = Array.isArray(entry.keys) ? entry.keys : (Array.isArray(entry.key) ? entry.key : []);
            for (const k of keys) {
                const trimmed = String(k || '').trim();
                if (trimmed) validKeywords.add(trimmed);
            }
        }

        if (validKeywords.size === 0) {
            console.warn('[GIC] purgeOrphanedKeywordsBeforeDropdown: 有効キーワードが0件です。誤削除防止のため削除をスキップします。');
            return;
        }

        console.log(`[GIC] 🔍 purgeOrphanedKeywordsBeforeDropdown: ロアブックに有効キーワード ${validKeywords.size} 件を検出`);

        // image_display_extension から残骸を削除
        const ctx = typeof getSTContext === 'function' ? getSTContext() : window.SillyTavern?.getContext?.();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (!char || char.name !== charName) {
            console.warn('[GIC] purgeOrphanedKeywordsBeforeDropdown: キャラクター不一致。削除をスキップします。');
            return;
        }

        const ext = char?.data?.extensions?.image_display_extension;
        if (!ext || typeof ext !== 'object') return;

        const protectedKeys = new Set(['default', 'thumbnail']);
        const keysToDelete = [];
        
        for (const key of Object.keys(ext)) {
            if (protectedKeys.has(key)) continue;
            const trimmedKey = String(key).trim();
            if (!trimmedKey) {
                keysToDelete.push(key);
                continue;
            }
            const keyParts = trimmedKey.split(',').map(s => s.trim()).filter(Boolean);
            const isStillValid = keyParts.some(part => validKeywords.has(part));
            if (!isStillValid) {
                keysToDelete.push(key);
            }
        }

        if (keysToDelete.length > 0) {
            const totalKeys = Object.keys(ext).filter(k => !protectedKeys.has(k)).length;
            if (keysToDelete.length >= totalKeys && totalKeys > 0) {
                console.warn('[GIC] ⚠️ 全てのキーワードが削除対象になります。誤削除防止のため削除をスキップします。');
                return;
            }
            
            console.log(`[GIC] 🧹 削除対象キーワード: ${keysToDelete.length} 件`, keysToDelete);
            
            for (const key of keysToDelete) {
                delete ext[key];
            }
            window.ImageDisplayTombstones?.markDeleted?.(charName, keysToDelete);
            
            try {
                if (window.CharStore?.saveCharacterExtension) {
                    window.CharStore.saveCharacterExtension('image_display_extension', ext, {
                        immediate: true,
                        replace: true,
                        unsetKeys: keysToDelete,
                    });
                }
                if (typeof window.saveCharacterDebounced === 'function') {
                    window.saveCharacterDebounced();
                } else if (typeof ctx?.saveCharacterDebounced === 'function') {
                    ctx.saveCharacterDebounced();
                }
            } catch (e) {
                console.warn('[GIC] 残骸キーワード保存エラー:', e);
            }
            
            console.log(`[GIC] 🧹 ドロップダウン表示前に残骸キーワード ${keysToDelete.length} 件を物理削除`);
            
            try {
                window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
                    detail: { charName, imageMap: ext }
                }));
            } catch (e) { /* ignore */ }
        } else {
            console.log('[GIC] ✅ 残骸キーワードは検出されませんでした');
        }
    } catch (e) {
        console.warn('[GIC] purgeOrphanedKeywordsBeforeDropdown error:', e);
    }
}

function createKeywordFilterDropdown() {
    let wrap = document.getElementById('gic-keyword-filter-dropdown');
    if (wrap) return wrap;

    const S = window.S || ((px) => px);
    wrap = document.createElement('div');
    wrap.id = 'gic-keyword-filter-dropdown';
    wrap.className = 'gic-keyword-filter-dropdown';
    wrap.style.setProperty('position', 'relative', 'important');
    wrap.style.setProperty('min-width', S(120) + 'px', 'important');
    wrap.style.setProperty('max-width', S(120) + 'px', 'important');
    wrap.style.setProperty('width', S(120) + 'px', 'important');
    wrap.style.setProperty('height', S(28) + 'px', 'important');
    wrap.style.setProperty('flex', '0 0 auto', 'important');
    wrap.style.setProperty('margin', '0', 'important');
    wrap.style.setProperty('box-sizing', 'border-box', 'important');

    // ── 閉じた状態の表示ボックス ──
    const box = document.createElement('div');
    box.className = 'gic-kw-box';
    box.style.setProperty('display', 'flex', 'important');
    box.style.setProperty('align-items', 'center', 'important');
    box.style.setProperty('justify-content', 'space-between', 'important');
    box.style.setProperty('height', '100%', 'important');
    box.style.setProperty('padding', `0 ${S(6)}px`, 'important');
    box.style.setProperty('font-size', S(12) + 'px', 'important');
    box.style.setProperty('border-radius', S(4) + 'px', 'important');
    box.style.setProperty('cursor', 'pointer', 'important');
    box.style.setProperty('background-color', '#2c5282', 'important');
    box.style.setProperty('color', '#ffffff', 'important');
    box.style.setProperty('border', '1px solid #63b3ed', 'important');
    box.style.setProperty('box-sizing', 'border-box', 'important');
    box.style.setProperty('white-space', 'nowrap', 'important');
    box.style.setProperty('overflow', 'hidden', 'important');

    const labelSpan = document.createElement('span');
    labelSpan.className = 'gic-kw-label';
    labelSpan.style.setProperty('overflow', 'hidden', 'important');
    labelSpan.style.setProperty('text-overflow', 'ellipsis', 'important');
    labelSpan.textContent = 'ALL';

    const arrow = document.createElement('span');
    arrow.textContent = '▼';
    arrow.style.setProperty('margin-left', S(4) + 'px', 'important');
    arrow.style.setProperty('flex', '0 0 auto', 'important');

    box.appendChild(labelSpan);
    box.appendChild(arrow);
    wrap.appendChild(box);

    // ── 開いたときのリスト本体（body直下に出してクリップ回避）──
    const list = document.createElement('div');
    list.className = 'gic-kw-list';
    list.style.setProperty('position', 'fixed', 'important');
    list.style.setProperty('z-index', '2147483647', 'important');
    list.style.setProperty('display', 'none', 'important');
    list.style.setProperty('width', S(350) + 'px', 'important');
    list.style.setProperty('max-height', '60vh', 'important');
    list.style.setProperty('overflow-y', 'auto', 'important');
    list.style.setProperty('background-color', '#1a2740', 'important');
    list.style.setProperty('border', '1px solid #63b3ed', 'important');
    list.style.setProperty('border-radius', S(4) + 'px', 'important');
    list.style.setProperty('box-shadow', '0 4px 16px rgba(0,0,0,0.6)', 'important');
    list.style.setProperty('box-sizing', 'border-box', 'important');
    document.body.appendChild(list);
    wrap._gicList = list;
    wrap._gicLabel = labelSpan;

    const closeList = () => {
        list.style.setProperty('display', 'none', 'important');
        wrap.dataset.open = '0';
    };
    
    // ★ openList を async にし、残骸削除を待機してからリストを表示する
    const openList = async () => {
        // ★ ドロップダウンを開く前に、ロアブックを権威ソースとして残骸を完全削除
        await purgeOrphanedKeywordsBeforeDropdown();
        
        // ★ async 関数になったため await で待機
        await updateKeywordFilterDropdownOptions();
        
        const rect = box.getBoundingClientRect();
        list.style.setProperty('left', Math.round(rect.left) + 'px', 'important');
        list.style.setProperty('top', Math.round(rect.bottom + 2) + 'px', 'important');
        // 画面右にはみ出す場合は左寄せ
        const listW = S(350);
        if (rect.left + listW > window.innerWidth - 8) {
            list.style.setProperty('left', Math.round(window.innerWidth - 8 - listW) + 'px', 'important');
        }
        list.style.setProperty('display', 'block', 'important');
        wrap.dataset.open = '1';
    };

    box.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (wrap.dataset.open === '1') closeList();
        else openList();
    }, true);

    // 外側クリックで閉じる
    document.addEventListener('click', (e) => {
        if (wrap.dataset.open !== '1') return;
        if (wrap.contains(e.target) || list.contains(e.target)) return;
        closeList();
    }, true);

    // リスト項目クリック（委譲）
    list.addEventListener('click', async (e) => {
        const opt = e.target.closest('.gic-kw-option');
        if (!opt) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const value = opt.dataset.value;
        GIC_SELECTED_KEYWORD_FILTER = value;
        labelSpan.textContent = _gicKwFilterLabel(value);
        wrap.dataset.value = value;
        closeList();

        const runKeywordRefresh = async () => {
            try {
                console.log(`[GIC] 🔄 キーワードフィルター切り替え: ${GIC_SELECTED_KEYWORD_FILTER}`);
                if (typeof applyKeywordFilterGalleryOnly === 'function') {
                    await applyKeywordFilterGalleryOnly();
                } else {
                    console.warn('[GIC] ⚠️ applyKeywordFilterGalleryOnly 関数が見つかりません');
                    _paginationSnapshot = { count: -1, since: 0, stable: false };
                    _lastPagerSignature = '';
                    _galleryTotalPagesCache = 0;
                    applyPageNumbers();
                    applyGalleryLayout();
                    scanAndSyncVideoBadges();
                }
            } catch (err) {
                console.warn('[GIC] keyword filter change error:', err);
            }
        };

        if (typeof scheduleKeywordGalleryRefresh === 'function') {
            scheduleKeywordGalleryRefresh(runKeywordRefresh, 350);
        } else {
            await runKeywordRefresh();
        }
    }, true);

    wrap.dataset.value = 'ALL';
    return wrap;
}

async function updateKeywordFilterDropdownOptions() {
    const wrap = document.getElementById('gic-keyword-filter-dropdown');
    if (!wrap || !wrap._gicList) return;
    const list = wrap._gicList;

    // 1. image_display_extension から候補を取得
    const candidateKeywords = new Set();
    try {
        const ctx = typeof getSTContext === 'function' ? getSTContext() : window.SillyTavern?.getContext?.();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        const ext = char?.data?.extensions?.image_display_extension;
        if (ext && typeof ext === 'object') {
            for (const key of Object.keys(ext)) {
                if (key !== 'default' && key !== 'thumbnail') {
                    candidateKeywords.add(key);
                }
            }
        }
    } catch (e) { /* ignore */ }

    // 2. ★ 新しいヘルパーでロアブックエントリを直接取得
    const validKeywords = new Set();
    let lorebookLoadSuccess = false;
    try {
        const entries = await _gicLoadWorldInfoEntriesForFilter();
        if (entries && typeof entries === 'object') {
            lorebookLoadSuccess = true;
            const entryList = Array.isArray(entries) ? entries : Object.values(entries);
            for (const entry of entryList) {
                if (!entry || typeof entry !== 'object') continue;
                const comment = String(entry.comment || '').trim();
                if (comment) validKeywords.add(comment);
                
                const keys = Array.isArray(entry.keys) ? entry.keys : (Array.isArray(entry.key) ? entry.key : []);
                for (const k of keys) {
                    const trimmed = String(k || '').trim();
                    if (trimmed) validKeywords.add(trimmed);
                }
            }
        }
    } catch (e) {
        console.warn('[GIC] updateKeywordFilterDropdownOptions: ロアブック取得エラー:', e);
    }

    // 3. フィルタリングロジック
    let finalKeywords;
    if (lorebookLoadSuccess && validKeywords.size > 0) {
        finalKeywords = Array.from(candidateKeywords)
            .filter(kw => validKeywords.has(kw))
            .sort();
        //console.log(`[GIC] 📋 ドロップダウン更新: 候補=${candidateKeywords.size}件, 有効=${validKeywords.size}件, 表示=${finalKeywords.length}件`);
    } else {
        finalKeywords = Array.from(candidateKeywords).sort();
        console.warn('[GIC] ⚠️ ロアブック取得失敗。全ての候補を表示します（残骸が残る可能性あり）。');
    }

    // 4. キーワード数が変わらなければ再構築しない（点滅防止）
    const sig = finalKeywords.length + '|' + finalKeywords.join('\u0001');
    if (list.dataset.gicSig === sig) return;
    list.dataset.gicSig = sig;

    const S = window.S || ((px) => px);
    list.innerHTML = '';

    const makeOption = (value, text) => {
        const opt = document.createElement('div');
        opt.className = 'gic-kw-option';
        opt.dataset.value = value;
        opt.textContent = text;
        opt.style.setProperty('padding', `${S(6)}px ${S(10)}px`, 'important');
        opt.style.setProperty('font-size', S(13) + 'px', 'important');
        opt.style.setProperty('color', '#ffffff', 'important');
        opt.style.setProperty('cursor', 'pointer', 'important');
        opt.style.setProperty('white-space', 'normal', 'important');
        opt.style.setProperty('word-break', 'break-word', 'important');
        opt.style.setProperty('border-bottom', '1px solid rgba(255,255,255,0.1)', 'important');
        opt.addEventListener('mouseenter', () => {
            opt.style.setProperty('background-color', '#2c5282', 'important');
        });
        opt.addEventListener('mouseleave', () => {
            opt.style.removeProperty('background-color');
        });
        return opt;
    };

    list.appendChild(makeOption('ALL', 'ALL'));
    list.appendChild(makeOption('NO-KEY', 'NO-KEY'));
    for (const kw of finalKeywords) {
        list.appendChild(makeOption('KEY:' + kw, kw));
    }

    // 5. 選択状態の復元
    const cur = wrap.dataset.value || 'ALL';
    if (cur !== 'ALL' && cur !== 'NO-KEY' && cur.startsWith('KEY:')) {
        const kw = cur.slice(4);
        if (!finalKeywords.includes(kw)) {
            wrap.dataset.value = 'ALL';
            GIC_SELECTED_KEYWORD_FILTER = 'ALL';
            if (wrap._gicLabel) wrap._gicLabel.textContent = 'ALL';
        }
    }
}

// Blob URL キャッシュから退避した URL を安全に破棄するヘルパー
function revokeBlobUrlSafely(url) {
    if (typeof url === 'string' && url.startsWith('blob:')) {
        try {
            URL.revokeObjectURL(url);
        } catch (_) { /* ignore */ }
    }
}

// 例: キャッシュへ登録する際に上限を超えた古い Blob URL を破棄
function setBlobCacheWithEviction(cache, key, blobUrl, maxEntries = 150) {
    if (!cache || !blobUrl) return;
    if (cache.has(key)) {
        const prev = cache.get(key);
        if (prev && prev !== blobUrl) {
            revokeBlobUrlSafely(prev);
        }
        cache.delete(key);
    }
    cache.set(key, blobUrl);

    while (cache.size > maxEntries) {
        const oldestKey = cache.keys().next().value;
        const oldestVal = cache.get(oldestKey);
        cache.delete(oldestKey);
        revokeBlobUrlSafely(oldestVal);
    }
}

(function installGicImageSrcInterceptor() {
    if (window.__gicImageSrcInterceptorInstalled) return;
    window.__gicImageSrcInterceptorInstalled = true;

    const TRANSPARENT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const TRANSPARENT_URL = `url('${TRANSPARENT}')`;

    // ---- 入力値の正規化（URLオブジェクト・String オブジェクトにも対応） ----
    function toStr(value) {
        if (value === null || value === undefined) return null;
        if (typeof value === 'string') return value;
        if (typeof value === 'object' && typeof value.href === 'string') return value.href;
        try { return String(value); } catch (e) { return null; }
    }

    function isBadThumbUrl(value) {
        const str = toStr(value);
        if (!str || str.length < 10) return false;
        if (str.indexOf('_thum.png') === -1) return false;
        if (str.startsWith('data:') || str.startsWith('blob:')) return false;
        return true;
    }

    function isBadCssValue(cssValue) {
        if (typeof cssValue !== 'string') return false;
        if (!cssValue.includes('_thum.png')) return false;
        if (cssValue.includes('blob:')) return false;
        if (cssValue.includes('data:')) return false;
        return true;
    }

    function rewriteHtml(html) {
        if (typeof html !== 'string' || !html.includes('_thum.png')) return html;
        html = html.replace(
            /(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']*_thum\.png[^"']*)(["'])/gi,
            (m, p1, p2, p3) => `${p1}${TRANSPARENT}${p3}`
        );
        html = html.replace(
            /url\(\s*['"]?[^'"\s\)]*_thum\.png[^'"\s\)]*['"]?\s*\)/gi,
            TRANSPARENT_URL
        );
        return html;
    }

    // ---- (A) HTMLImageElement.prototype.src ----
    function parseUrl(value) {
        const str = toStr(value);
        if (!str) return null;
        try {
            const urlObj = new URL(str, window.location.origin);
            const m = urlObj.pathname.match(/^\/user\/images\/([^/]+)\/([^/]+)$/);
            if (!m) return null;
            const charName = decodeURIComponent(m[1]);
            const thumbFileName = decodeURIComponent(m[2]);
            if (thumbFileName.endsWith('_img_thum.png')) {
                const origName = window.__gicListReverseMap?.get(thumbFileName);
                if (!origName) return null;
                return { type: 'image', charName, origName, thumbFileName };
            }
            const vm = thumbFileName.match(/^(.+)_(mp4|webm)_thum\.png$/i);
            if (vm) {
                return {
                    type: 'video',
                    charName,
                    videoFileName: `${vm[1]}.${vm[2].toLowerCase()}`,
                    thumbFileName,
                };
            }
            return null;
        } catch (e) { return null; }
    }

    function resolveSync(info) {
        if (!info) return null;
        try {
            if (info.type === 'image') {
                const key = `${info.charName}:${info.origName}:imgthumb`;
                return _imgBlobUrlCache?.get(key) || null;
            }
            if (info.type === 'video') {
                const key = `${info.charName}:${info.videoFileName}`;
                return _thumbUrlCache?.get(key) || null;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function resolveAsync(info) {
        if (!info) return null;
        try {
            if (info.type === 'image') {
                return window.GicApi?._ensureImageThumbCached?.(info.origName, info.charName) || null;
            }
            if (info.type === 'video') {
                return window.GicApi?._ensureVideoThumbCached?.(info.videoFileName, info.charName) || null;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function interceptImgSrc(el, value, doSet) {
        if (!isBadThumbUrl(value)) {
            if (el && el.dataset && el.dataset.gicPendingSrc) {
                delete el.dataset.gicPendingSrc;
            }
            return false;
        }
    
        const str = toStr(value);
        if (!str) return false;
    
        if (el.dataset && el.dataset.gicPendingSrc === str && el.getAttribute('src')) {
            return true;
        }
        if (el.dataset) {
            el.dataset.gicPendingSrc = str;
        }
    
        const info = parseUrl(value);
        const syncBlob = resolveSync(info);
        if (syncBlob) {
            doSet.call(el, syncBlob);
            return true;
        }
    
        doSet.call(el, TRANSPARENT);
        const asyncPromise = resolveAsync(info);
        if (asyncPromise) {
            Promise.resolve(asyncPromise).then((blobUrl) => {
                if (!blobUrl) return;
                if (!el.isConnected) return;
                if (!el.dataset || el.dataset.gicPendingSrc !== str) return;
                doSet.call(el, blobUrl);
            }).catch(() => {});
        }
        return true;
    }

    const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    if (desc && desc.set && desc.get) {
        const origSet = desc.set;
        Object.defineProperty(HTMLImageElement.prototype, 'src', {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: function(value) {
                if (interceptImgSrc(this, value, origSet)) return;
                return origSet.call(this, value);
            },
        });
    }

    // ---- (B) Element.prototype.setAttribute ----
    const origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value) {
        if (this instanceof HTMLImageElement && name === 'src') {
            if (interceptImgSrc(this, value, function(v) { origSetAttr.call(this, 'src', v); })) return;
        }
        return origSetAttr.call(this, name, value);
    };

    // ---- (C) innerHTML ----
    try {
        const descIH = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
        if (descIH && descIH.set && descIH.get) {
            const origSetIH = descIH.set;
            Object.defineProperty(Element.prototype, 'innerHTML', {
                configurable: true,
                enumerable: descIH.enumerable,
                get: descIH.get,
                set: function(value) {
                    return origSetIH.call(this, rewriteHtml(value));
                },
            });
        }
    } catch (e) { /* ignore */ }

    // ---- (D) insertAdjacentHTML ----
    try {
        const origInsertAdjacentHTML = Element.prototype.insertAdjacentHTML;
        Element.prototype.insertAdjacentHTML = function(position, html) {
            return origInsertAdjacentHTML.call(this, position, rewriteHtml(html));
        };
    } catch (e) { /* ignore */ }

    // ---- (E) backgroundImage setter ----
    try {
        const bgDesc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'backgroundImage');
        if (bgDesc && bgDesc.set && bgDesc.get) {
            const origBgSet = bgDesc.set;
            Object.defineProperty(CSSStyleDeclaration.prototype, 'backgroundImage', {
                configurable: true,
                enumerable: bgDesc.enumerable,
                get: bgDesc.get,
                set: function(value) {
                    if (isBadCssValue(value)) {
                        return origBgSet.call(this, TRANSPARENT_URL);
                    }
                    return origBgSet.call(this, value);
                },
            });
        }
    } catch (e) { /* ignore */ }

    // ---- (F) setProperty ----
    try {
        const origSetProperty = CSSStyleDeclaration.prototype.setProperty;
        CSSStyleDeclaration.prototype.setProperty = function(name, value, priority) {
            if ((name === 'background-image' || name === 'background') && isBadCssValue(value)) {
                return origSetProperty.call(this, name, TRANSPARENT_URL, priority);
            }
            return origSetProperty.call(this, name, value, priority);
        };
    } catch (e) { /* ignore */ }

    console.log('[GIC] 🎯 画像インターセプタ設置完了（src/attr/innerHTML/insertAdjacentHTML/bg/setProperty）');
})();

const PROMPT_STORE_KEY = 'gic_prompt_store_v1';
const NEGATIVE_PROMPT_STORE_KEY = 'gic_negative_prompt_store_v1';
const MODEL_STORE_KEY = 'gic_model_store_v1';
const _modelStore = createScopedJsonStore(
    MODEL_STORE_KEY,
    '[GIC] model store save failed:'
);

function setImageModel(charName, fileName, modelName) {
    if (!charName || !fileName) return;
    if (typeof modelName !== 'string' || !modelName.trim()) return;
    _modelStore.set(charName, fileName.trim(), modelName.trim());
}

function getImageModel(charName, fileName) {
    if (!charName || !fileName) return null;
    return _modelStore.get(charName, fileName.trim()) || null;
}

function normalizeModelDisplayName(rawName) {
    if (!rawName || typeof rawName !== 'string') return '';
    let name = rawName.trim();
    if (!name || name.endsWith('.json')) return '';
    // パス区切りが含まれる場合は末尾のファイル名部分を取得
    name = name.split('/').pop().split('\\').pop();
    // よくあるモデル拡張子を除去
    name = name.replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, '');
    return name.trim();
}

function getCurrentImageGenerationModel() {
    const candidateSelectors = [
        '#sd_model',
        '#comfy_model',
        'select[id*="sd_model"]',
        'select[id*="model"][id*="sd"]',
        'select[id*="comfy"][id*="model"]',
        '#sd_checkpoint',
        'select[name*="model"]',
    ];

    for (const selector of candidateSelectors) {
        const el = document.querySelector(selector);
        if (!el || el.tagName !== 'SELECT') continue;
        const opt = el.options?.[el.selectedIndex] || null;
        const raw = (opt && (opt.textContent || opt.value)) || el.value || '';
        const normalized = normalizeModelDisplayName(raw);
        if (normalized) return normalized;
    }

    return '';
}

window.getCurrentImageGenerationModel = getCurrentImageGenerationModel;

function createScopedJsonStore(storageKey, warnPrefix) {
    let cache = null;

    const load = () => {
        if (cache !== null) return cache;
        try {
            const raw = localStorage.getItem(storageKey);
            const parsed = raw ? JSON.parse(raw) : {};
            cache = (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
                ? parsed
                : {};
        } catch (e) {
            cache = {};
        }
        return cache;
    };

    const save = (store) => {
        const target = store || cache;
        if (!target) return;
        cache = target;
        try {
            localStorage.setItem(storageKey, JSON.stringify(target));
        } catch (e) {
            console.warn(warnPrefix, e);
        }
    };

    const set = (charName, fileName, text) => {
        if (!charName || !fileName) return;
        if (typeof text !== 'string' || !text.trim()) return;
        const store = load();
        store[`${charName}:${fileName}`] = text;
        save(store);
    };

    const get = (charName, fileName) => {
        if (!charName || !fileName) return null;
        const store = load();
        return store[`${charName}:${fileName}`] || null;
    };

    return { load, save, set, get };
}

function registerImageModelFromCurrentWorkflow(charName, fileNames) {
    if (!charName) return;
    const modelName = getCurrentImageGenerationModel();
    if (!modelName) return;

    const list = Array.isArray(fileNames) ? fileNames : [fileNames];
    for (const name of list) {
        if (typeof name === 'string' && name.trim()) {
            setImageModel(charName, name.trim(), modelName);
        }
    }
}

const _promptStore = createScopedJsonStore(
    PROMPT_STORE_KEY,
    '[GIC] prompt store save failed:'
);
const _negPromptStore = createScopedJsonStore(
    NEGATIVE_PROMPT_STORE_KEY,
    '[GIC] negative prompt store save failed:'
);

function loadPromptStore() {
    return _promptStore.load();
}

function savePromptStore(store) {
    _promptStore.save(store);
}

function setImagePrompt(charName, fileName, prompt) {
    _promptStore.set(charName, fileName, prompt);
    registerImageModelFromCurrentWorkflow(charName, fileName);
}

function getImagePrompt(charName, fileName) {
    return _promptStore.get(charName, fileName);
}

function loadNegPromptStore() {
    return _negPromptStore.load();
}

function saveNegPromptStore(store) {
    _negPromptStore.save(store);
}

function setImageNegativePrompt(charName, fileName, prompt) {
    _negPromptStore.set(charName, fileName, prompt);
}

function getImageNegativePrompt(charName, fileName) {
    return _negPromptStore.get(charName, fileName);
}

function ensureGicBaseFetch() {
    if (!window.__gicOriginalFetch && typeof window.fetch === 'function') {
        window.__gicOriginalFetch = window.fetch.bind(window);
    }
    if (!Array.isArray(window.__gicFetchInterceptors)) {
        window.__gicFetchInterceptors = [];
    }
    if (!window.__gicUnifiedFetchInstalled && window.__gicOriginalFetch) {
        window.__gicUnifiedFetchInstalled = true;
        const baseFetch = window.__gicOriginalFetch;
        window.fetch = async function (input, init) {
            const url = typeof input === 'string' ? input : (input?.url || '');
            for (const hook of window.__gicFetchInterceptors) {
                if (!hook || typeof hook.match !== 'function' || typeof hook.run !== 'function') continue;
                if (hook.match(url, input, init)) {
                    return hook.run(baseFetch.bind(this), input, init, arguments);
                }
            }
            return baseFetch.apply(this, arguments);
        };
    }
}

(function installImgThumbListFilter() {
    ensureGicBaseFetch();
    if (!window.__gicFetchInterceptors) return;
    if (window.__gicImgThumbListFilterInstalled) return;
    window.__gicImgThumbListFilterInstalled = true;

    window.__gicFetchInterceptors.push({
        name: 'imgThumbListFilter',
        match: (url) => typeof url === 'string' && url.includes('/api/images/list'),
        run: async (_boundBaseFetch, _input, init, rawArgs) => {
            const baseFetch = window.__gicOriginalFetch || window.fetch;
            const resp = await baseFetch.apply(window, rawArgs);
            if (!resp.ok) return resp;
            try {
                const data = await resp.clone().json();
                if (!Array.isArray(data)) return resp;

                // /api/images/list の生データから、そのキャラの実在ファイル一覧を保存
                let requestChar = '';
                try {
                    requestChar = JSON.parse(init?.body || '{}')?.folder || '';
                } catch (e) { /* ignore */ }
                if (requestChar) {
                    const known = new Set();
                    for (const f of data) {
                        if (typeof f !== 'string') continue;
                        const base = f.split('/').pop().split('?')[0];
                        if (!/_thum\.png$/i.test(base) && !/_img_thum\.png$/i.test(base)) {
                            known.add(base);
                        }
                    }
                    _gicKnownFilesByChar.set(requestChar, known);
                    while (_gicKnownFilesByChar.size > MAX_KNOWN_CHAR_LISTS) {
                        const oldest = _gicKnownFilesByChar.keys().next().value;
                        if (oldest === requestChar) break;
                        _gicKnownFilesByChar.delete(oldest);
                    }
                }

                let filterExcluded = 0;
                let registeredFiles = null;
                let keywordMatchedFiles = null;
                const currentFilter = (typeof GIC_SELECTED_KEYWORD_FILTER !== 'undefined')
                    ? GIC_SELECTED_KEYWORD_FILTER
                    : 'ALL';

                if (currentFilter !== 'ALL') {
                    try {
                        const reverseMap = buildKeywordReverseMap();
                        if (currentFilter === 'NO-KEY') {
                            registeredFiles = new Set(reverseMap.keys());
                        } else if (currentFilter.startsWith('KEY:')) {
                            const targetKw = currentFilter.slice(4);
                            keywordMatchedFiles = new Set();
                            for (const [fileName, kw] of reverseMap.entries()) {
                                if (kw === targetKw) keywordMatchedFiles.add(fileName);
                            }
                        }
                    } catch (e) { /* ignore */ }
                }

                let replaced = 0;
                let removed = 0;
                let duplicateKept = 0;
                const filtered = [];
                const usedThumbs = new Set();

                for (const f of data) {
                    if (typeof f !== 'string') { filtered.push(f); continue; }

                    if (currentFilter !== 'ALL') {
                        let checkName = f;
                        if (f.endsWith('_thum.png') || f.endsWith('_img_thum.png')) {
                            const orig = resolveOriginalFileName(f);
                            if (orig) checkName = orig;
                        }
                        const cleanCheckName = checkName.split('/').pop().split('?')[0];

                        let shouldExclude = false;
                        if (currentFilter === 'NO-KEY') {
                            if (registeredFiles && registeredFiles.has(cleanCheckName)) {
                                shouldExclude = true;
                            }
                        } else if (currentFilter.startsWith('KEY:')) {
                            if (keywordMatchedFiles && !keywordMatchedFiles.has(cleanCheckName)) {
                                shouldExclude = true;
                            }
                        }

                        if (shouldExclude) {
                            filterExcluded++;
                            continue;
                        }
                    }

                    if (f.endsWith('_img_thum.png')) { removed++; continue; }
                    if (f.endsWith('_thum.png')) {
                        filtered.push(f);
                        continue;
                    }
                    if (/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(f)) {
                        const thumbName = imageFileToThumbName(f);
                        if (thumbName) {
                            if (usedThumbs.has(thumbName)) {
                                filtered.push(f);
                                duplicateKept++;
                                continue;
                            }
                            filtered.push(thumbName);
                            usedThumbs.add(thumbName);
                            replaced++;
                            try {
                                if (!window.__gicListReverseMap) {
                                    window.__gicListReverseMap = new Map();
                                }
                                window.__gicListReverseMap.set(thumbName, f);
                            } catch (e) { /* ignore */ }
                            continue;
                        }
                    }
                    filtered.push(f);
                }

                try {
                    const reqBody = init?.body ? JSON.parse(init.body) : null;
                    const charName = reqBody?.folder || null;
                    if (charName) {
                        for (const f of filtered) {
                            if (typeof f !== 'string' || !f.endsWith(IMG_THUMB_SUFFIX)) continue;
                            const orig = window.__gicListReverseMap?.get(f);
                            if (orig) ensureImageThumbnail(orig, charName).catch(() => {});
                        }
                    }
                } catch (e) { /* ignore */ }

                if (replaced === 0 && removed === 0 && duplicateKept === 0 && filterExcluded === 0) {
                    return resp;
                }
                console.debug(
                    `[GIC] 🚫 /api/images/list: 入力=${data.length}, ` +
                    `元画像→サムネ置換=${replaced}, サムネ除外=${removed}, ` +
                    `重複維持=${duplicateKept}, フィルター除外=${filterExcluded}, 出力=${filtered.length}`
                );
                return new Response(JSON.stringify(filtered), {
                    status: resp.status,
                    statusText: resp.statusText,
                    headers: resp.headers,
                });
            } catch (e) {
                return resp;
            }
        },
    });
    console.log('[GIC] 🚫 /api/images/list で元画像→サムネイル置換 + キーワードフィルターを有効化');
})();

const MODULE_NAME = 'generate_image_controller';
const UNREGISTER_BUTTON_ID = 'gic-unregister-button';
const DELETE_IMAGE_BUTTON_ID = 'gic-delete-image-button';
const DELETE_CONFIRM_DIALOG_ID = 'gic-delete-confirm-dialog';
const GALLERY_BUTTON_ID = 'gic-open-gallery-button';
const INPUT_LOCK_CLASS = 'gic-input-locked';
const COMBINED_PREP_DELAY_MS = 5000;
const HIDDEN_MES_CLASS = 'gic-hidden-message';

const COMFY_CACHE_KEY = 'gic_comfyUnavailable';

// ★ SD設定から実際の ComfyUI URL を取得してプローブ候補に含める
//   Colab + localtunnel 環境では 127.0.0.1:8188 ではアクセスできないため、
//   ユーザーが SD 設定に登録した URL を最優先でプローブする。
function getComfyUIProbeCandidates() {
    const candidates = [];
    try {
        const ctx = getContext();
        const sdSettings = ctx?.extensionSettings?.sd;
        // SD 設定に登録された URL を最優先
        const urls = [
            sdSettings?.comfy_url,
            sdSettings?.comfyui_url,
            sdSettings?.url,
            sdSettings?.server_url,
        ];
        for (const u of urls) {
            if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) {
                const trimmed = u.trim().replace(/\/+$/, '');
                if (!candidates.includes(trimmed)) candidates.push(trimmed);
            }
        }
    } catch (e) { /* ignore */ }
    // ローカル候補（デスクトップ環境用）
    if (!candidates.includes('http://127.0.0.1:8188')) candidates.push('http://127.0.0.1:8188');
    if (!candidates.includes('http://localhost:8188')) candidates.push('http://localhost:8188');
    return candidates;
}
const COMFYUI_PROBE_TIMEOUT_MS = 3000;

const GALLERY_WINDOW_SELECTORS = ['#gallery'];

const GALLERY_PREVIEW_SELECTORS = [
    '.galleryImageDraggable',
    '#gallery .galleryImageDraggable',
];

const GALLERY_PREVIEW_MARGIN_X = 0;
const GALLERY_PREVIEW_MARGIN_Y = 0;
const GALLERY_PREVIEW_SCALE_MULTIPLIER = 1.0;
const GALLERY_PREVIEW_MAX_WIDTH = 1440;
const GALLERY_PREVIEW_CLOSE_SCALE = 2.5;
const GALLERY_WINDOW_CLOSE_SCALE = 2.5;
const GALLERY_WINDOW_HEIGHT_DELTA = 600;
const GALLERY_WINDOW_MAX_VIEWPORT_MARGIN = 20;
const GALLERY_PAGINATION_HEIGHT = 40;
const GALLERY_WINDOW_WIDTH_EXTRA = 88;
const PAGINATION_PAGE_SIZE = 10;
const PAGINATION_MAX_VISIBLE = 10;
const PAGINATION_OFFSET_LEFT = 15;
const PAGINATION_OFFSET_UP = 20;
const GALLERY_WARMUP_DELAY_MS = 2000;
const GALLERY_WARMUP_RENDER_WAIT_MS = 1000;
const GALLERY_WARMUP_PRELOAD_TIMEOUT_MS = 20000;
const GALLERY_WARMUP_HOLD_MS = 3000;
const PAGINATION_STABLE_DELAY_MS = 600;
const GALLERY_PREPARE_RETRY_INTERVAL_MS = 800;
const GALLERY_PREPARE_MAX_RETRIES = 15;

// === Video Thumbnail Cache ===
const THUMB_BASE_SIZE = 260;
const THUMB_SUFFIX = '_thum.png';
const THUMB_CONCURRENCY = 2;
const THUMB_GEN_TIMEOUT_MS = 30000;
const THUMB_EXIST_CACHE_TTL_MS = 60000;

// === IndexedDB Thumbnail Cache ===
const THUMB_DB_NAME = 'gic_thumbnails';
const THUMB_DB_STORE = 'thumbs';
const THUMB_DB_VERSION = 1;

// === Image Blob Cache (通常画像用) ===
const IMG_DB_NAME = 'gic_image_cache';
const IMG_DB_STORE = 'images';
const IMG_DB_VERSION = 1;
const IMG_PRELOAD_CHUNK = 3;
const IMG_PRELOAD_DELAY_MS = 50;

// === Image Thumbnail Cache ===
const IMG_THUMB_SUFFIX = '_img_thum.png';
const IMG_THUMB_BASE_SIZE = 260;
const IMG_THUMB_MANIFEST_KEY = 'gic_image_thumb_manifest';

// ============================================================
// ★ サムネキャッシュバージョン
//   解像度ごとに異なるサイズのサムネイルを使うため、サイズを
//   キャッシュバージョンに含める。解像度変更時には古いキャッシュを破棄する。
// ============================================================
const THUMB_CACHE_BASE_VERSION = 260;
const THUMB_CACHE_VERSION_KEY = 'gic_thumb_cache_version_v1';
let _cacheVersionReadyPromise = null;

const THUMB_BASE_WIDTH = 1920;
const THUMB_BASE_HEIGHT = 1080;
const THUMB_MIN_SCALE = 1;
const THUMB_MAX_SCALE = 2;

function getThumbnailScale() {
    // screen はモニタ解像度を参照し、devicePixelRatio で OS の表示倍率も補正する。
    const dpr = Number(window.devicePixelRatio) || 1;
    const width = Number(window.screen?.width) || window.innerWidth;
    const height = Number(window.screen?.height) || window.innerHeight;
    const scale = Math.min(
        (width * dpr) / THUMB_BASE_WIDTH,
        (height * dpr) / THUMB_BASE_HEIGHT,
    );
    return Math.max(THUMB_MIN_SCALE, Math.min(THUMB_MAX_SCALE, scale));
}

function getThumbnailSize(baseSize) {
    return Math.max(1, Math.round(baseSize * getThumbnailScale()));
}

function getThumbnailCacheVersion() {
    return `${THUMB_CACHE_BASE_VERSION}-${getThumbnailSize(THUMB_BASE_SIZE)}`;
}

// 既知の画像サムネイル（メモリマニフェスト）
const _imgThumbKnown = new Set();
// ★ 逆引きマップ（thumbName → originalFileName）
const _imgThumbReverseMap = new Map();
// キャラクターごとの実在ファイル一覧。古いキャラのサムネイルDOMが
// 新しいキャラのフォルダURLを生成して404になるのを防ぐ。
const _gicKnownFilesByChar = new Map();
const MAX_KNOWN_CHAR_LISTS = 3;
// ★ 404 等で失敗したサムネイルの記録（無限リトライ防止）
const _failedThumbs = new Set();

// ============================================================
// ★ サムネ/元画像/動画サムネを判別して元ファイル名を返す
//    - image_img_thum.png で逆引きマップに登録済み → 対応する元画像名
//    - 未登録の _img_thum.png → null（背景画像をそのまま使う）
//    - video_mp4_thum.png → null
//    - ★ window.__gicListReverseMap（/api/images/list 由来）も参照
// ============================================================
function resolveOriginalFileName(fileName) {
    if (!fileName || typeof fileName !== 'string') return null;

    if (fileName.endsWith(IMG_THUMB_SUFFIX)) {
        /* ① マニフェスト由来の逆引きマップ */
        if (_imgThumbReverseMap.has(fileName)) {
            return _imgThumbReverseMap.get(fileName);
        }
        /* ② リスト取得時に記録した逆引きマップ
              （初回ロード・localStorage 未保有時でも元画像を解決できる） */
        try {
            if (window.__gicListReverseMap?.has(fileName)) {
                return window.__gicListReverseMap.get(fileName);
            }
        } catch (e) { /* ignore */ }
        return null;
    }
    if (fileName.endsWith('_thum.png')) return null;  // video thumb
    return fileName;
}

// ===== 状態 =====
let lastGeneratedImageUrl = null;
// ★ 現在表示中の画像の登録情報（登録解除ボタンの制御用）
//   { charName, fileName, entryKeys: [...] } または null
//   entryKeys は登録されている全キーワード（複数可）
let _currentRegisteredKeywords = null;
// 合体モード固定（背景生成・事前設定モードは廃止）
let _inputLocked = false;
let _combinedPrepActive = false;
let _inputLockTimeout = null;

const processedMessageKeys = new Set();

let currentPreviewEl = null;
let isApplyingLayout = false;

const galleryBaseHeightCache = new WeakMap();

const galleryBaseWidthCache = new WeakMap();
let _lastWindowWidthForGallery = 0;

let _galleryOpenCache = { value: false, timestamp: 0 };
const GALLERY_OPEN_CACHE_TTL = 100;

let _paginationSnapshot = { count: -1, since: 0, stable: false };
let _paginationWindowStart = 0;
let _paginationWindowManual = false;
let _galleryTotalPagesCache = 0;
let _lastPagerSignature = '';

let _galleryOpenInFlight = false;
let _galleryOpenInFlightSetAt = 0;
const GALLERY_OPEN_IN_FLIGHT_MS = 1500;
const GALLERY_OPEN_IN_FLIGHT_MAX_MS = 3000;

function markGalleryOpenInFlight() {
    _galleryOpenInFlight = true;
    _galleryOpenInFlightSetAt = Date.now();
}

function clearGalleryOpenInFlight() {
    _galleryOpenInFlight = false;
    _galleryOpenInFlightSetAt = 0;
}

function isGalleryOpenInFlight() {
    if (!_galleryOpenInFlight) return false;
    // ★ 通常タイムアウトまたは最大タイムアウトを超えたら強制解除
    if (Date.now() - _galleryOpenInFlightSetAt > GALLERY_OPEN_IN_FLIGHT_MAX_MS) {
        console.warn('[GIC] 🚨 in-flight フラグがタイムアウトしたため強制解除します');
        clearGalleryOpenInFlight();
        return false;
    }
    return true;
}

let warmupState = 'idle';

// ===== 一括選択機能の状態 =====
let _bulkDeleteMode = false;
const _bulkDeleteSelected = new Map();
let _bulkDeleteHeaderObserver = null;
let _lastTrashToggleAt = 0;
const TRASH_TOGGLE_DEBOUNCE_MS = 1500;

let _sdSourceChecked = false;

// ★ 動画サムネイルキャッシュ状態
const _thumbExistCache = new Map();
const _thumbUrlCache = new Map();
let _thumbProcessingActive = false;
let _thumbDbPromise = null;

// ★ 画像 blob キャッシュ状態
let _imgDbPromise = null;
const _imgBlobUrlCache = new Map();
const _previewUrlCache = new Map();
const MAX_PREVIEW_BLOB_CACHE = 12;
const _previewInflight = new Map();
let _imgPreloading = false;

// ★ ギャラリーの開閉状態追跡
let lastGalleryStateForGic = null;

// ★ STJEditor 再オープンの状態
let _stjReopenScheduled = false;

// ★ ページ切替時のレイアウトロック
let _pageSwitchInProgress = false;
let _pageSwitchOrigVisibility = '';
let _pageSwitchStartTime = 0;
const PAGE_SWITCH_MAX_DURATION_MS = 5000;

function forceResetPageSwitch(reason) {
    if (reason) console.warn(`[GIC] forceResetPageSwitch: ${reason}`);
    const gallery = document.getElementById('gallery');
    if (gallery) gallery.classList.remove('gic-page-switching');
    _pageSwitchInProgress = false;
    _pageSwitchStartTime = 0;
}

function isPageSwitchStale() {
    if (!_pageSwitchInProgress) return false;
    if (!_pageSwitchStartTime) return true;
    return Date.now() - _pageSwitchStartTime > PAGE_SWITCH_MAX_DURATION_MS;
}

// ===== ユーティリティ =====
function wait(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function isVideoFile(url) {
    if (!url || typeof url !== 'string') return false;
    return /\.(mp4|webm)(\?|#|$)/i.test(url);
}

function createDebouncedTask(fn, delayMs = 150) {
    let timerId = null;
    let running = false;
    let queued = false;

    const schedule = (overrideDelay = delayMs) => {
        if (timerId) clearTimeout(timerId);
        timerId = setTimeout(async () => {
            timerId = null;
            if (running) {
                queued = true;
                return;
            }
            running = true;
            queued = false;
            try {
                await fn();
            } catch (err) {
                console.warn('[GIC] debounced task error:', err);
            } finally {
                running = false;
                if (queued) {
                    queued = false;
                    schedule(50);
                }
            }
        }, overrideDelay);
    };

    schedule.cancel = () => {
        if (timerId) {
            clearTimeout(timerId);
            timerId = null;
        }
        queued = false;
    };

    return schedule;
}

async function waitForCondition(predicate, { timeoutMs = 4000, intervalMs = 100 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            if (predicate()) return true;
        } catch (_) { /* ignore */ }
        await wait(intervalMs);
    }
    try {
        return Boolean(predicate());
    } catch (_) {
        return false;
    }
}

function fullUrlFromPath(path) {
    if (!path) return null;
    if (/^https?:\/\//i.test(path)) return path;
    return '/' + path.replace(/^\/+/, '');
}

function checkImageExists(url) {
    if (!url || typeof url !== 'string' || !url.trim()) {
        return Promise.resolve(false);
    }
    const cleanUrl = url.trim();

    return new Promise((resolve) => {
        if (isVideoFile(cleanUrl)) {
            const v = document.createElement('video');
            v.preload = 'metadata';
            v.onloadedmetadata = () => resolve(true);
            v.onerror = () => resolve(false);
            v.src = cleanUrl;
        } else {
            const img = new Image();
            img.onload = () => resolve(true);
            img.onerror = () => resolve(false);
            img.src = cleanUrl;
        }
    });
}

async function checkComfyUIAvailable() {
    const originalFetch = window.__gicOriginalFetch || window.fetch;
    const candidates = getComfyUIProbeCandidates();
    for (const baseUrl of candidates) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), COMFYUI_PROBE_TIMEOUT_MS);
            // ★ mode: 'cors' を明示し、credentials は same-origin に
            const resp = await originalFetch.call(window, `${baseUrl}/system_stats`, {
                method: 'GET',
                signal: controller.signal,
                mode: 'cors',
                credentials: 'omit',
                cache: 'no-store',
            });
            clearTimeout(timeoutId);
            if (resp.ok) {
                console.info(`[GIC] ComfyUI 検出 OK: ${baseUrl}`);
                return true;
            }
        } catch (e) {
            console.debug(`[GIC] ComfyUI probe ${baseUrl} → 例外: ${e.message || e}`);
        }
    }
    return false;
}

async function ensureSdSourceConsistency() {
    if (_sdSourceChecked) return;
    _sdSourceChecked = true;

    try {
        const ctx = getContext();
        const sdSettings = ctx?.extensionSettings?.sd;
        if (!sdSettings) {
            console.debug('[GIC] SD設定が見つかりません（SD拡張無効の可能性）');
            return;
        }

        const currentSource = sdSettings.source;
        if (currentSource !== 'comfy') {
            console.debug(`[GIC] SDソースは "${currentSource}" のため調整不要`);
            localStorage.setItem(COMFY_CACHE_KEY, 'false');
            return;
        }

        // ★ SD 設定に登録されている ComfyUI URL を取得
        //   （Colab + localtunnel 環境では 127.0.0.1:8188 に到達できないため、
        //    ユーザーが明示的に設定した外部 URL を尊重する）
        const sdUrl = (
            sdSettings?.comfy_url ||
            sdSettings?.comfyui_url ||
            sdSettings?.url ||
            sdSettings?.server_url ||
            ''
        ).trim();
        const isExternalUrl = /^https?:\/\//i.test(sdUrl) &&
                              !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(sdUrl);

        if (isExternalUrl) {
            console.info(
                `[GIC] 外部 ComfyUI URL が設定されています: "${sdUrl}" → ` +
                `プローブをスキップし、SDソースを "comfy" のまま維持します`
            );
            // ★ 外部 URL 設定時はプローブせず、キャッシュを「利用可能」に
            //   これにより comfy_boot.js の fetch ブロックも回避される
            localStorage.setItem(COMFY_CACHE_KEY, 'false');
            return;
        }

        // ローカル URL（または URL 未設定）の場合のみプローブを実行
        const comfyAvailable = await checkComfyUIAvailable();

        if (comfyAvailable) {
            console.info('[GIC] ComfyUI 接続確認 OK → SDソースは "comfy" のまま維持');
            localStorage.setItem(COMFY_CACHE_KEY, 'false');
            return;
        }

        console.warn('[GIC] ComfyUI 未検出 → SDソースを "none" に切り替えます');
        localStorage.setItem(COMFY_CACHE_KEY, 'true');

        for (let attempt = 1; attempt <= 5; attempt++) {
            try {
                sdSettings.source = 'none';
                if (typeof ctx.saveSettingsDebounced === 'function') {
                    ctx.saveSettingsDebounced();
                }
                try {
                    const scriptMod = await import('../../../../../script.js');
                    if (typeof scriptMod.saveSettings === 'function') {
                        scriptMod.saveSettings();
                    }
                } catch (e) { /* ignore */ }
            } catch (e) {
                console.warn(`[GIC] sd.source 保存試行 ${attempt} でエラー:`, e);
            }
            await wait(400);
            if (sdSettings.source === 'none') {
                console.info(`[GIC] ✅ sd.source を "none" に確定 (試行 ${attempt}回目)`);
                return;
            }
        }
        console.warn('[GIC] sd.source を "none" に設定できませんでした。次回ロード時に再試行します');
    } catch (e) {
        console.warn('[GIC] SDソース自動調整に失敗:', e);
    }
}

function loadPersistedState() {
    try {
        const ctx = getContext();
        const st = ctx?.extensionSettings?.[MODULE_NAME];
        if (!st) return;
        if (typeof st.lastGeneratedImageUrl === 'string') lastGeneratedImageUrl = st.lastGeneratedImageUrl;
        console.log(`[GIC] 永続状態を復元（合体モード固定）: lastUrl=${lastGeneratedImageUrl}`);
    } catch (e) {
        console.warn('[GIC] 永続状態の読込に失敗:', e);
    }
}

function savePersistedState() {
    try {
        const ctx = getContext();
        if (!ctx) return;
        if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = {};
        ctx.extensionSettings[MODULE_NAME].lastGeneratedImageUrl = lastGeneratedImageUrl;
        if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
    } catch (e) {
        console.warn('[GIC] 永続状態の保存に失敗:', e);
    }
}

async function validatePersistedState() {
    // ★ 合体モード固定のため override 状態の検証は不要
    if (!lastGeneratedImageUrl) return;

    const exists = await checkImageExists(lastGeneratedImageUrl);
    if (!exists) {
        console.warn(`[GIC] 永続化された画像URLが存在しません: ${lastGeneratedImageUrl}`);
        lastGeneratedImageUrl = null;
        savePersistedState();
    } else {
        console.log(`[GIC] 永続化された画像URLの存在を確認: ${lastGeneratedImageUrl}`);
    }
}

function getCurrentCharacterName() {
    try {
        const ctx = getContext();

        if (ctx?.character?.name) {
            return ctx.character.name;
        }

        if (ctx?.characters
            && ctx?.characterId !== undefined
            && ctx?.characterId !== null) {
            const c = ctx.characters[ctx.characterId];
            if (c?.name) return c.name;
        }
    } catch (e) { /* ignore */ }

    return null;
}

(function injectGalleryLayoutStyle() {
    if (document.getElementById('gic-gallery-layout-style')) return;
    const style = document.createElement('style');
    style.id = 'gic-gallery-layout-style';

    const panelSel      = GALLERY_PREVIEW_SELECTORS.join(', ');
    const closeSel      = GALLERY_PREVIEW_SELECTORS.map(s => `${s} .dragClose`).join(', ');
    const closeHoverSel = GALLERY_PREVIEW_SELECTORS.map(s => `${s}:hover .dragClose`).join(', ');
    const promptOverlaySel = GALLERY_PREVIEW_SELECTORS.map(s => `${s} .gic-prompt-overlay`).join(', ');
    const promptOverlayHoverSel = GALLERY_PREVIEW_SELECTORS.map(s => `${s}:hover .gic-prompt-overlay`).join(', ');
    
    style.textContent = `
        ${panelSel} {
            position: fixed !important;
            top: 50% !important;
            left: 0 !important;
            right: auto !important;
            bottom: auto !important;
            transform: translateY(-50%) !important;
            transform-origin: left center !important;
            margin: 0 !important;
            visibility: hidden !important;
            z-index: 15000 !important;
        }

        ${closeSel} {
            position: fixed !important;
            left: 0 !important;
            top: 50% !important;
            transform: scale(calc(${GALLERY_PREVIEW_CLOSE_SCALE} * var(--exp-scale, 1))) !important;
            transform-origin: left center !important;
            display: inline-block !important;
            opacity: 0 !important;
            pointer-events: none !important;
            transition: opacity 0.15s ease !important;
            z-index: 15001 !important;
            margin: 0 !important;
        }

        ${closeHoverSel} {
            opacity: 1 !important;
            pointer-events: auto !important;
        }
        #gallery,
        #gallery *,
        .gic-pagination-pager,
        .gic-pagination-pager * {
            user-select: none !important;
            -webkit-user-select: none !important;
            -moz-user-select: none !important;
            -ms-user-select: none !important;
        }

        .nGY2GalleryBottom {
            display: flex !important;
            align-items: center !important;
            justify-content: flex-start !important;
            gap: 6px !important;
            width: 100% !important;
            max-width: 100% !important;
            margin-left: 0 !important;
            margin-right: auto !important;
            text-align: left !important;
        }

        .nGY2paginationNext,
        .nGY2paginationPrev,
        [class*="paginationNext"],
        [class*="paginationPrev"],
        [class*="PaginationNext"],
        [class*="PaginationPrev"],
        [data-nanogallery2-pagination-next],
        [data-nanogallery2-pagination-prev] {
            display: none !important;
            visibility: hidden !important;
            pointer-events: none !important;
            width: 0 !important;
            height: 0 !important;
            overflow: hidden !important;
        }

        .nGY2paginationRectangle,
        .nGY2paginationRectangleCurrentPage {
            height: calc(var(--exp-scale, 1) * ${GALLERY_PAGINATION_HEIGHT}px) !important;
            min-height: calc(var(--exp-scale, 1) * ${GALLERY_PAGINATION_HEIGHT}px) !important;
            max-height: calc(var(--exp-scale, 1) * ${GALLERY_PAGINATION_HEIGHT}px) !important;
            position: relative !important;
            background-color: transparent !important;
            background-image: none !important;
            border: none !important;
            border-color: transparent !important;
            outline: none !important;
            box-shadow: none !important;
        }
        .nGY2paginationRectangleCurrentPage::before,
        .nGY2paginationRectangleCurrentPage::after {
            display: none !important;
            content: none !important;
        }

        .gic-page-number {
            position: absolute !important;
            top: 50% !important;
            left: 50% !important;
            transform: translate(-50%, -50%) !important;
            font-weight: bold !important;
            font-size: calc(var(--exp-scale, 1) * 16px) !important;
            color: #000000 !important;
            -webkit-text-stroke: 3px #ffffff !important;
            paint-order: stroke fill !important;
            pointer-events: none !important;
            z-index: 10 !important;
            line-height: 1 !important;
            user-select: none !important;
            font-family: sans-serif !important;
        }

        .nGY2paginationRectangle.gic-hidden-by-pager,
        .nGY2paginationRectangleCurrentPage.gic-hidden-by-pager {
            position: absolute !important;
            left: -9999px !important;
            top: -9999px !important;
            width: 1px !important;
            height: 1px !important;
            min-width: 1px !important;
            max-width: 1px !important;
            min-height: 1px !important;
            max-height: 1px !important;
            padding: 0 !important;
            margin: 0 !important;
            overflow: hidden !important;
            pointer-events: none !important;
            opacity: 0 !important;
            flex: 0 0 auto !important;
        }

        .gic-pagination-pager {
            position: fixed !important;
            display: flex !important;
            align-items: center !important;
            gap: calc(var(--exp-scale, 1) * 4px) !important;
            z-index: 2147483647 !important;
            pointer-events: auto !important;
        }

        .gic-pagination-pager .gic-pagination-page,
        .gic-pagination-pager .gic-pagination-nav {
            width: calc(var(--exp-scale, 1) * 38px) !important;
            min-width: calc(var(--exp-scale, 1) * 38px) !important;
            max-width: calc(var(--exp-scale, 1) * 38px) !important;
            height: calc(var(--exp-scale, 1) * 45px) !important;
            min-height: calc(var(--exp-scale, 1) * 45px) !important;
            max-height: calc(var(--exp-scale, 1) * 45px) !important;
            padding: 0 !important;
            font-size: calc(var(--exp-scale, 1) * 14px) !important;
            font-weight: bold !important;
            font-family: sans-serif !important;
            color: #000000 !important;
            background-color: rgba(255, 255, 255, 0.6) !important;
            border: 1px solid rgba(0, 0, 0, 0.3) !important;
            border-radius: calc(var(--exp-scale, 1) * 4px) !important;
            cursor: pointer !important;
            user-select: none !important;
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            line-height: 1 !important;
            box-sizing: border-box !important;
            margin: 0 !important;
            pointer-events: auto !important;
        }
        .gic-pagination-pager .gic-pagination-page:hover,
        .gic-pagination-pager .gic-pagination-nav:hover {
            background-color: rgba(255, 255, 255, 0.95) !important;
        }
        .gic-pagination-pager .gic-pagination-current {
            background-color: #0a84ff !important;
            color: #ffffff !important;
        }

        .gic-pagination-pager .gic-pagination-page.gic-pagination-disabled,
        .gic-pagination-pager .gic-pagination-nav.gic-pagination-disabled {
            opacity: 0.3 !important;
            cursor: not-allowed !important;
            pointer-events: none !important;
        }
        .gic-pagination-pager .gic-pagination-page.gic-pagination-disabled:hover,
        .gic-pagination-pager .gic-pagination-nav.gic-pagination-disabled:hover {
            background-color: rgba(255, 255, 255, 0.6) !important;
        }

        .nGY2GalleryTop,
        .nGY2GalleryHeader {
            display: none !important;
        }

        .gic-bulk-selected {
            outline: 10px solid #ff3b30 !important;
            outline-offset: -10px !important;
            box-shadow:
                0 0 24px rgba(255, 59, 48, 1),
                inset 0 0 24px rgba(255, 59, 48, 0.75) !important;
            opacity: 0.9 !important;
        }

        .gic-bulk-selected::after {
            content: '' !important;
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            width: 100% !important;
            height: 100% !important;
            background-color: rgba(255, 59, 48, 0.45) !important;
            pointer-events: none !important;
            z-index: 5 !important;
            display: block !important;
            box-sizing: border-box !important;
        }

        .gallery-folder-input.gic-bulk-shortened-input {
            flex: 0 1 290px !important;
            max-width: 290px !important;
            min-width: 180px !important;
        }

        /* 変更後（margin の左だけ 22px に変更） */
        .gic-bulk-delete-button {
            margin: 0 !important;
            flex: 0 0 auto !important;
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            height: 28px !important;
            padding: 0 8px !important;
            margin: 0 !important;
            font-size: 12px !important;
            font-weight: bold !important;
            color: #ffffff !important;
            background-color: #0e2dc7 !important;
            border: 1px solid #63b3ed !important;
            border-radius: 4px !important;
            cursor: pointer !important;
            user-select: none !important;
            box-sizing: border-box !important;
            white-space: nowrap !important;
            opacity: 1 !important;
            pointer-events: auto !important;
            transition: background-color 0.15s ease, opacity 0.15s ease !important;
        }
        .gic-bulk-delete-button:hover {
            background-color: #3239e1 !important;
        }
        body.gic-bulk-delete-mode .gic-bulk-delete-button {
            background-color: #00ab50 !important;
            border-color: #2b6cb0 !important;
        }
        body.gic-bulk-delete-mode .gic-bulk-delete-button:hover {
            background-color: #008765 !important;
        }

        .gic-bulk-delete-button.gic-bulk-delete-disabled {
            opacity: 0.3 !important;
            cursor: not-allowed !important;
            pointer-events: none !important;
            background-color: #d9534f !important;
        }

        body.gic-bulk-delete-mode #gallery {
            position: fixed !important;
            outline: calc(var(--exp-scale, 1) * 5px) solid #ff3b30 !important;
            outline-offset: calc(var(--exp-scale, 1) * -5px) !important;
            box-shadow: 0 0 calc(var(--exp-scale, 1) * 24px) rgba(255, 59, 48, 0.6) inset !important;
        }

        body.gic-bulk-delete-mode #gallery::before {
            content: var(--gic-bulk-banner-text, 'Bulk selection mode — click images to select');
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            padding: calc(var(--exp-scale, 1) * 6px) calc(var(--exp-scale, 1) * 12px);
            background-color: #ff3b30;
            color: #ffffff;
            font-size: calc(var(--exp-scale, 1) * 13px);
            font-weight: bold;
            font-family: sans-serif;
            line-height: 1.4;
            text-align: center;
            z-index: 2147483646;
            pointer-events: none;
            box-sizing: border-box;
        }

        body.gic-bulk-delete-mode .nGY2GThumbnail,
        body.gic-bulk-delete-mode .nGY2GThumbnail_l1 {
            cursor: crosshair !important;
        }

        .gic-bulk-removing {
            animation: gicFadeOutShrink 0.25s ease forwards !important;
        }
        @keyframes gicFadeOutShrink {
            0%   { opacity: 1; transform: scale(1); }
            100% { opacity: 0; transform: scale(0.6); }
        }

        #gic-open-gallery-button.gic-gallery-loading {
            opacity: 0.2 !important;
            pointer-events: none !important;
            cursor: wait !important;
            filter: grayscale(0.8) !important;
        }
        #gic-open-gallery-button.gic-gallery-loading:hover {
            opacity: 0.2 !important;
            background-color: #444 !important;
        }

        .gic-dragging-to-json {
            opacity: 0.5 !important;
            outline: 3px solid #ffd54f !important;
            outline-offset: -3px !important;
        }

        body.gic-dragging #gallery,
        body.gic-dragging #gallery * {
            transition: none !important;
            animation: none !important;
        }

        body.gic-dragging .gic-pagination-pager,
        body.gic-dragging .gic-pagination-pager * {
            pointer-events: none !important;
            user-select: none !important;
        }

        body.gic-dragging #gallery,
        body.gic-dragging #gallery * {
            pointer-events: none !important;
        }

        /* ============================================================
           ★ 動画サムネイル用 🎬 バッジ
           ============================================================ */
        .gic-video-badge {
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

        /* ============================================================
           ★ ギャラリーサムネイル: キーワードラベル（中央下端）
           ============================================================ */
        .gic-keyword-label {
            position: absolute !important;
            bottom: calc(var(--exp-scale, 1) * 3px) !important;
            left: 50% !important;
            transform: translateX(-50%) !important;
            max-width: calc(100% - var(--exp-scale, 1) * 6px) !important;
            font-size: calc(var(--exp-scale, 1) * 16px) !important;
            font-weight: bold !important;
            color: #ffffff !important;
            text-align: center !important;
            white-space: nowrap !important;
            overflow: hidden !important;
            text-overflow: ellipsis !important;
            pointer-events: none !important;
            z-index: 15 !important;
            user-select: none !important;
            -webkit-user-select: none !important;
            -webkit-text-stroke: calc(var(--exp-scale, 1) * 1.5px) #000000 !important;
            paint-order: stroke fill !important;
            text-shadow:
                calc(var(--exp-scale, 1) * -1px) calc(var(--exp-scale, 1) * -1px) 0 #000,
                calc(var(--exp-scale, 1) * 1px)  calc(var(--exp-scale, 1) * -1px) 0 #000,
                calc(var(--exp-scale, 1) * -1px) calc(var(--exp-scale, 1) * 1px)  0 #000,
                calc(var(--exp-scale, 1) * 1px)  calc(var(--exp-scale, 1) * 1px)  0 #000,
                0 0 calc(var(--exp-scale, 1) * 3px) rgba(0, 0, 0, 0.8) !important;
            box-sizing: border-box !important;
            line-height: 1.2 !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif !important;
        }

        /* ============================================================
           ★ ギャラリーサムネイル: 正方形
           ============================================================ */
        #gallery .nGY2GThumbnail,
        #gallery .nGY2GThumbnail_l1,
        #gallery .nGY2Item {
            background-color: #000 !important;
            box-sizing: border-box !important;
            overflow: hidden !important;
            opacity: 1 !important;
            border: 0 !important;
            padding: 0 !important;
            margin: 0 !important;
        }

        #gallery .nGY2GThumbnail::before,
        #gallery .nGY2GThumbnail_l1::before,
        #gallery .nGY2Item::before {
            display: none !important;
        }

        #gallery .nGY2GThumbnailSub {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: 100% !important;
            max-width: 100% !important;
            max-height: 100% !important;
            padding: 0 !important;
            margin: 0 !important;
            border: 0 !important;
            box-sizing: border-box !important;
            overflow: hidden !important;
        }

        /* ★ opacity: 0 を削除（動画サムネ・未知サムネ・GIFサムネは背景そのままで表示） */
        #gallery .nGY2TnImg {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: 100% !important;
            max-width: 100% !important;
            max-height: 100% !important;
            background-size: contain !important;
            background-position: center center !important;
            background-repeat: no-repeat !important;
            background-color: transparent !important;
            z-index: 1 !important;
            visibility: visible !important;
            transform: none !important;
            margin: 0 !important;
            padding: 0 !important;
            border: 0 !important;
            box-sizing: border-box !important;
        }

        #gallery .nGY2TnImgBack {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: 100% !important;
            max-width: 100% !important;
            max-height: 100% !important;
            background-color: transparent !important;
            z-index: 0 !important;
            opacity: 0 !important;
            visibility: hidden !important;
            transform: none !important;
            margin: 0 !important;
            padding: 0 !important;
            border: 0 !important;
            box-sizing: border-box !important;
        }

        #gallery .nGY2GThumbnailImg,
        #gallery .nGY2TnImg2 {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: 100% !important;
            max-width: 100% !important;
            max-height: 100% !important;
            object-fit: contain !important;
            padding: 0 !important;
            margin: 0 !important;
            border: 0 !important;
            box-sizing: border-box !important;
            display: none !important;
            opacity: 0 !important;
            visibility: hidden !important;
        }

        #gallery .nGY2GThumbnail > img,
        #gallery .nGY2GThumbnail_l1 > img,
        #gallery .gic-gallery-thumb-img {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: 100% !important;
            max-width: 100% !important;
            max-height: 100% !important;
            object-fit: contain !important;
            display: block !important;
            z-index: 2 !important;
            opacity: 1 !important;
            visibility: visible !important;
            pointer-events: none !important;
            transform: none !important;
            margin: 0 !important;
            padding: 0 !important;
            background-color: transparent !important;
        }

        #gallery .gic-gallery-image-cached {
            position: absolute !important;
            top: 0 !important;
            left: 0 !important;
            width: 100% !important;
            height: 100% !important;
            max-width: 100% !important;
            max-height: 100% !important;
            object-fit: contain !important;
            display: block !important;
            z-index: 2 !important;
            opacity: 1 !important;
            visibility: visible !important;
            pointer-events: none !important;
            margin: 0 !important;
            padding: 0 !important;
            background-color: transparent !important;
        }

        #gallery.gic-page-switching .nGY2GThumbnail,
        #gallery.gic-page-switching .nGY2GThumbnail_l1,
        #gallery.gic-page-switching .nGY2Item,
        #gallery.gic-page-switching .nGY2GallerySub,
        #gallery.gic-page-switching .nGY2GallerySub * {
            transition: none !important;
            animation: none !important;
            visibility: hidden !important;
        }

        /* ヘッダー削除ボタン: 通常は灰色・無効、一括選択モードで赤・有効 */
        #gic-header-delete-button {
            margin: 0 !important;
            flex: 0 0 auto !important;
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            height: 28px !important;
            padding: 0 8px !important;
            font-size: 12px !important;
            font-weight: bold !important;
            color: #ffffff !important;
            background-color: #ff0000 !important;
            border: 1px solid #718096 !important;
            border-radius: 4px !important;
            cursor: not-allowed !important;
            user-select: none !important;
            box-sizing: border-box !important;
            white-space: nowrap !important;
            opacity: 0.1 !important;
            pointer-events: none !important;
            transition: background-color 0.15s ease, opacity 0.15s ease !important;
        }
        #gic-header-delete-button.gic-header-delete-active {
            background-color: #cc0000 !important;
            border-color: #fecaca !important;
            cursor: pointer !important;
            opacity: 1 !important;
            pointer-events: auto !important;
            box-shadow: 0 0 8px rgba(250, 0, 0, 0.9) !important;
            filter: grayscale(0.3) !important;
        }
        #gic-header-delete-button.gic-header-delete-active:hover {
            background-color: #ff0000 !important;
            filter: grayscale(0.1) !important;
            box-shadow: 0 0 12px rgba(239, 68, 68, 0.9) !important;
        }

        /* ネイティブの🗑（Delete mode）ボタンは常に非表示 */
        #gallery .right_menu_button[title="Delete mode"],
        #gallery .right_menu_button[title*="Delete" i],
        #gallery .right_menu_button[title*="削除"],
        #gallery .right_menu_button.fa-trash,
        #gallery .right_menu_button[class*="fa-trash"] {
            display: none !important;
        }

        /* ★ 「Add Image」ボタンを非表示（ギャラリーへの直接アップロードを禁止） */
        #gallery .menu_button_icon[title="Add Image"],
        #gallery .menu_button_icon[title="画像を追加"],
        #gallery .menu_button_icon:has(.fa-plus) {
            display: none !important;
            visibility: hidden !important;
            opacity: 0 !important;
            pointer-events: none !important;
            width: 0 !important;
            height: 0 !important;
            overflow: hidden !important;
            margin: 0 !important;
            padding: 0 !important;
        }

        body.gic-bulk-delete-mode #gallery::before {
            right: auto !important;
            left: 0 !important;
            text-align: left !important;
        }

        #gic-floating-bulk-exit {
            display: none;
            position: fixed;
            align-items: center;
            justify-content: center;
            height: 28px;
            padding: 0 8px;
            font-size: 12px;
            font-weight: bold;
            font-family: inherit;
            color: #ffffff;
            background-color: #d9534f;
            border: 2px solid #ffffff;
            border-radius: 4px;
            cursor: pointer;
            user-select: none;
            box-sizing: border-box;
            white-space: nowrap;
            pointer-events: auto;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.6);
            z-index: 2147483647;
            transition: background-color 0.15s ease;
        }
        body.gic-bulk-delete-mode #gic-floating-bulk-exit {
            display: inline-flex;
        }
        #gic-floating-bulk-exit:hover {
            background-color: #c9302c;
        }

        /* ============================================================
           ★ 拡大ビュー用プロンプトオーバーレイ（ギャラリー ＋ セルモーダル拡大ビュー）
           ============================================================ */
        ${promptOverlaySel},
        #stj_cell_modal .gic-prompt-overlay,
        .stj-cell-modal .gic-prompt-overlay {
            opacity: 0 !important;
            pointer-events: none !important;
            transition: opacity 0.15s ease !important;
        }
        ${promptOverlayHoverSel},
        #stj_cell_modal .stj-cell-preview:hover .gic-prompt-overlay,
        #stj_cell_modal .stj-image-preview:hover .gic-prompt-overlay,
        #stj_cell_modal .gic-lightbox:hover .gic-prompt-overlay,
        #stj_cell_modal [class*="preview"]:hover .gic-prompt-overlay,
        #stj_cell_modal .gic-prompt-overlay:hover,
        .stj-cell-modal [class*="preview"]:hover .gic-prompt-overlay,
        .stj-cell-modal .gic-prompt-overlay:hover {
            opacity: 1 !important;
            pointer-events: auto !important;
        }

        /* ============================================================
           ★ 拡大ビュー用プロンプトオーバーレイ（解像度スケーリング対応）
           createPromptOverlay() の inline style より優先されるよう !important を付与
           ============================================================ */
        .gic-prompt-overlay {
            position: absolute !important;
            bottom: calc(var(--exp-scale, 1) * 8px) !important;
            left: calc(var(--exp-scale, 1) * 8px) !important;
            right: auto !important;
            transform: none !important;
            width: max-content !important;
            max-width: min(calc(var(--exp-scale, 1) * 700px), calc(100% - var(--exp-scale, 1) * 16px)) !important;
            display: flex !important;
            flex-direction: column !important;
            gap: calc(var(--exp-scale, 1) * 6px) !important;
            z-index: 15001 !important;
            box-sizing: border-box !important;
            align-items: flex-start !important;
        }

        .gic-prompt-overlay .gic-keyword-label-btn {
            align-self: flex-start !important;
            padding: calc(var(--exp-scale, 1) * 6px) calc(var(--exp-scale, 1) * 12px) !important;
            background: #444444 !important;
            color: #ffffff !important;
            border: 1px solid #666666 !important;
            border-radius: calc(var(--exp-scale, 1) * 4px) !important;
            font-size: calc(var(--exp-scale, 1) * 12px) !important;
            font-family: inherit !important;
            pointer-events: none !important;
            user-select: none !important;
        }

        .gic-prompt-overlay .gic-keyword-text {
            align-self: flex-start !important;
            padding: calc(var(--exp-scale, 1) * 6px) calc(var(--exp-scale, 1) * 12px) !important;
            background: #000000 !important;
            color: #ffffff !important;
            border: 2px solid #000000 !important;
            border-radius: calc(var(--exp-scale, 1) * 4px) !important;
            font-size: calc(var(--exp-scale, 1) * 20px) !important;
            font-weight: bold !important;
            font-family: inherit !important;
            pointer-events: none !important;
            user-select: none !important;
            max-width: 100% !important;
            word-break: break-word !important;
            line-height: 1.3 !important;
            box-sizing: border-box !important;
        }

        .gic-prompt-overlay .gic-copy-row {
            display: flex !important;
            flex-wrap: wrap !important;
            gap: calc(var(--exp-scale, 1) * 6px) !important;
            align-items: flex-start !important;
            pointer-events: auto !important;
            align-self: flex-start !important;
        }

        .gic-prompt-overlay .gic-copy-row > button {
            padding: calc(var(--exp-scale, 1) * 6px) calc(var(--exp-scale, 1) * 12px) !important;
            background: #444444 !important;
            color: #ffffff !important;
            border: 1px solid #666666 !important;
            border-radius: calc(var(--exp-scale, 1) * 4px) !important;
            cursor: pointer !important;
            font-size: calc(var(--exp-scale, 1) * 12px) !important;
            font-family: inherit !important;
            pointer-events: auto !important;
        }

        .gic-prompt-overlay .gic-copy-row > button:hover {
            background: #666666 !important;
        }

        .gic-prompt-overlay .gic-prompt-panel,
        .gic-prompt-overlay .gic-negative-prompt-panel {
            padding: calc(var(--exp-scale, 1) * 10px) calc(var(--exp-scale, 1) * 12px) !important;
            border-radius: calc(var(--exp-scale, 1) * 4px) !important;
            font-size: calc(var(--exp-scale, 1) * 12px) !important;
            font-family: monospace !important;
            white-space: pre-wrap !important;
            word-break: break-word !important;
            overflow-wrap: anywhere !important;
            box-sizing: border-box !important;
            line-height: 1.4 !important;
            max-height: calc(100vh - var(--exp-scale, 1) * 120px) !important;
            overflow-y: auto !important;
            width: 100% !important;
        }

        .gic-prompt-overlay .gic-prompt-panel {
            background: rgba(0, 0, 0, 0.88) !important;
            color: #ffffff !important;
            border: 1px solid #555555 !important;
        }

        .gic-prompt-overlay .gic-negative-prompt-panel {
            background: rgba(40, 0, 0, 0.88) !important;
            color: #ffcccc !important;
            border: 1px solid #884444 !important;
        }

        /* ============================================================
           ★ 解像度スケーリング: ギャラリーヘッダーの各要素
           ============================================================ */
        #gic-header-right-group {
            gap: calc(var(--exp-scale, 1) * 6px) !important;
        }
        .dragTitle .gallery-sort-select {
            font-size: calc(var(--exp-scale, 1) * 14px) !important;
            height: calc(var(--exp-scale, 1) * 28px) !important;
            min-height: calc(var(--exp-scale, 1) * 28px) !important;
            padding: 0 calc(var(--exp-scale, 1) * 6px) !important;
            border-radius: calc(var(--exp-scale, 1) * 4px) !important;
            box-sizing: border-box !important;
        }
        .dragTitle > .flex-container > .menu_button.menu_button_icon {
            font-size: calc(var(--exp-scale, 1) * 14px) !important;
            height: calc(var(--exp-scale, 1) * 28px) !important;
            min-height: calc(var(--exp-scale, 1) * 28px) !important;
            padding: 0 calc(var(--exp-scale, 1) * 8px) !important;
            border-radius: calc(var(--exp-scale, 1) * 4px) !important;
            box-sizing: border-box !important;
            display: inline-flex !important;
            align-items: center !important;
            gap: calc(var(--exp-scale, 1) * 4px) !important;
            visiblity: collapse !important;
        }
        .dragTitle > .flex-container > .menu_button.menu_button_icon > i,
        .dragTitle > .flex-container > .menu_button.menu_button_icon > div {
            font-size: calc(var(--exp-scale, 1) * 12px) !important;
        }
        
    `;
    document.head.appendChild(style);
    console.log('[GIC] 🖼️ ギャラリー配置CSSを注入しました');
})();

const SPLIT_LAYOUT_STYLE_ID = 'gic-split-overlay-style';

function adjustSplitImageGap(container, overlay) {
    if (!container || !overlay) return;
    const mediaEl = container.querySelector(
        'img, video, canvas, .stj-media-zoom-content'
    );
    if (!mediaEl) return;

    // ★ 初回のみ 0px に初期化。2回目以降は現在値を維持して ResizeObserver ループを防止
    if (!container.dataset.gicGapInitialized) {
        mediaEl.style.setProperty('margin-left', '0px', 'important');
        mediaEl.style.setProperty('margin-right', 'auto', 'important');
        container.dataset.gicGapInitialized = '1';
    }

    requestAnimationFrame(() => {
        const hostRect = container.getBoundingClientRect();
        const ovRect = overlay.getBoundingClientRect();
        const imgRect = mediaEl.getBoundingClientRect();
        if (!hostRect.width || !ovRect.width || !imgRect.height) return;
        const rightAreaWidth = Math.max(0, hostRect.width - ovRect.width);
        let renderedWidth = imgRect.width;
        const natW = mediaEl.naturalWidth || mediaEl.videoWidth || 0;
        const natH = mediaEl.naturalHeight || mediaEl.videoHeight || 0;
        if (natW > 0 && natH > 0) {
            const fitByHeight = imgRect.height * (natW / natH);
            renderedWidth = Math.min(rightAreaWidth, fitByHeight);
        }
        const originalGap = Math.max(0, (rightAreaWidth - renderedWidth) / 2);
        const targetGap = Math.round(originalGap * 0.25);

        // ★ targetGap が変化していない場合は style 変更をスキップ
        const lastGap = container.dataset.gicLastGap;
        if (lastGap === String(targetGap)) return;
        container.dataset.gicLastGap = String(targetGap);

        mediaEl.style.setProperty('margin-left', `${targetGap}px`, 'important');
        mediaEl.style.setProperty('margin-right', 'auto', 'important');
        gicOverlayLog('split-gap-adjusted', {
            rightAreaWidth: Math.round(rightAreaWidth),
            renderedWidth: Math.round(renderedWidth),
            originalGap: Math.round(originalGap),
            targetGap,
        }, true);
    });
}

function bindSplitGapObservers(container, overlay) {
    if (!container || !overlay) return;

    const runAdjust = () => adjustSplitImageGap(container, overlay);
    runAdjust();

    const mediaEl = container.querySelector('img, video, canvas, .stj-media-zoom-content');
    if (mediaEl && !mediaEl.dataset.gicGapBound) {
        mediaEl.dataset.gicGapBound = '1';
        mediaEl.addEventListener('load', runAdjust);
        mediaEl.addEventListener('loadedmetadata', runAdjust);
    }

    if (!container.dataset.gicGapResizeBound && typeof ResizeObserver === 'function') {
        container.dataset.gicGapResizeBound = '1';
        const ro = new ResizeObserver(() => runAdjust());
        ro.observe(container);
        ro.observe(overlay);
    }
}

function injectSplitOverlayStyle() {
    if (document.getElementById(SPLIT_LAYOUT_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = SPLIT_LAYOUT_STYLE_ID;
    style.textContent = `
        .gic-split-host {
            display: flex !important;
            flex-direction: row !important;
            align-items: center !important;
            justify-content: flex-start !important;
            gap: 0 !important;
            overflow: hidden !important;
        }
        .gic-split-host > img,
        .gic-split-host > video,
        .gic-split-host > canvas,
        .gic-split-host > .stj-media-zoom-content {
            order: 2 !important;
            flex: 0 1 auto !important;
            width: auto !important;
            max-width: 75% !important;
            height: auto !important;
            max-height: 100% !important;
            object-fit: contain !important;
            margin-top: 0 !important;
            margin-bottom: 0 !important;
            margin-right: auto !important;
            position: relative !important;
        }
        .gic-split-host > .gic-prompt-overlay {
            order: 1 !important;
            position: relative !important;
            top: auto !important;
            right: auto !important;
            bottom: auto !important;
            left: auto !important;
            transform: none !important;
            flex: 0 0 25% !important;
            width: 25% !important;
            min-width: 180px !important;
            max-width: 25% !important;
            height: 100% !important;
            max-height: 100% !important;
            overflow-y: auto !important;
            overflow-x: hidden !important;
            z-index: 15001 !important;
            box-sizing: border-box !important;
        }
        .gic-split-host > .gic-prompt-overlay .gic-keyword-text {
            font-size: calc(var(--exp-scale, 1) * 14px) !important;
            word-break: break-word !important;
        }
        .gic-split-host > .gic-prompt-overlay .gic-prompt-panel,
        .gic-split-host > .gic-prompt-overlay .gic-negative-prompt-panel {
            max-height: 28vh !important;
            width: 100% !important;
        }
    `;
    document.head.appendChild(style);
}

function applySplitOverlayLayout(container, overlay) {
    if (!container || !overlay) return;
    if (typeof isExpandedZoomBox === 'function' && !isExpandedZoomBox(container)) {
        overlay.remove();
        container.classList.remove('gic-split-host');
        delete container.dataset.gicSplitApplied;
        return;
    }
    injectSplitOverlayStyle();
    const isModalOrZoom = Boolean(
        container.closest('#stj_cell_modal, .stj-cell-modal, #stj_media_zoom, .stj-media-zoom, [id*="cell"][id*="modal"], [class*="cell"][class*="modal"], [class*="lightbox"]')
    );
    if (!isModalOrZoom) return;

    // ★ 既に適用済みの場合は style 再設定をスキップ
    if (container.classList.contains('gic-split-host') && container.dataset.gicSplitApplied === '1') {
        return;
    }

    if (!container.classList.contains('gic-split-host')) {
        container.classList.add('gic-split-host');
    }
    container.dataset.gicSplitApplied = '1';

    overlay.style.setProperty('position', 'relative', 'important');
    overlay.style.setProperty('top', 'auto', 'important');
    overlay.style.setProperty('right', 'auto', 'important');
    overlay.style.setProperty('bottom', 'auto', 'important');
    overlay.style.setProperty('left', 'auto', 'important');
    overlay.style.setProperty('transform', 'none', 'important');
    overlay.style.setProperty('width', '25%', 'important');
    overlay.style.setProperty('max-width', '25%', 'important');
    overlay.style.setProperty('min-width', '180px', 'important');
    overlay.style.setProperty('height', '100%', 'important');
    overlay.style.setProperty('overflow-y', 'auto', 'important');

    bindSplitGapObservers(container, overlay);
}

(function injectUnregisterButtonStyle() {
    if (document.getElementById('gic-unregister-button-style')) return;
    const style = document.createElement('style');
    style.id = 'gic-unregister-button-style';
    style.textContent = `
        #${UNREGISTER_BUTTON_ID} {
            position: fixed;
            left: -9999px;
            top: -9999px;
            height: calc(var(--exp-scale, 1) * 50px);
            padding: 0 calc(var(--exp-scale, 1) * 8px);
            background-color: #d4c11e;
            color: #1a202c;
            border: 1px solid #e38d14;
            border-radius: calc(var(--exp-scale, 1) * 4px);
            cursor: pointer;
            display: none;
            align-items: center;
            justify-content: center;
            font-size: calc(var(--exp-scale, 1) * 13px);
            font-weight: bold;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
            z-index: 15000;
            box-shadow: 0 calc(var(--exp-scale, 1) * 2px) calc(var(--exp-scale, 1) * 8px) rgba(0, 0, 0, 0.5);
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.15s ease, background-color 0.15s ease;
            box-sizing: border-box;
            white-space: nowrap;
            user-select: none;
            line-height: 1;
        }

        #${UNREGISTER_BUTTON_ID}.gic-unregister-visible {
            display: flex;
        }

        body.chat-bulb-hover #${UNREGISTER_BUTTON_ID}.gic-unregister-visible {
            opacity: 0.3;
            pointer-events: auto;
        }

        html body #${UNREGISTER_BUTTON_ID}.gic-unregister-visible:hover {
            opacity: 1 !important;
            background-color: #fcf526 !important;
            pointer-events: auto !important;
        }

        html body.tsp-open #${UNREGISTER_BUTTON_ID},
        html body.gallery-open #${UNREGISTER_BUTTON_ID},
        html body.stj-editor-open #${UNREGISTER_BUTTON_ID},
        html body.variable-battle-active #${UNREGISTER_BUTTON_ID} {
            display: none !important;
            pointer-events: none !important;
            opacity: 0 !important;
        }

        #${DELETE_IMAGE_BUTTON_ID} {
            position: fixed;
            left: -9999px;
            top: -9999px;
            height: calc(var(--exp-scale, 1) * 50px);
            padding: 0 calc(var(--exp-scale, 1) * 8px);
            background-color: #c53030;
            color: #ffffff;
            border: 1px solid #9b2c2c;
            border-radius: calc(var(--exp-scale, 1) * 4px);
            cursor: pointer;
            display: none;
            align-items: center;
            justify-content: center;
            font-size: calc(var(--exp-scale, 1) * 13px);
            font-weight: bold;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
            z-index: 15000;
            box-shadow: 0 calc(var(--exp-scale, 1) * 2px) calc(var(--exp-scale, 1) * 8px) rgba(0, 0, 0, 0.5);
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.15s ease, background-color 0.15s ease;
            box-sizing: border-box;
            white-space: nowrap;
            user-select: none;
            line-height: 1;
        }

        #${DELETE_IMAGE_BUTTON_ID}.gic-delete-image-visible {
            display: flex;
        }

        body.chat-bulb-hover #${DELETE_IMAGE_BUTTON_ID}.gic-delete-image-visible {
            opacity: 0.3;
            pointer-events: auto;
        }

        html body #${DELETE_IMAGE_BUTTON_ID}.gic-delete-image-visible:hover {
            opacity: 1 !important;
            background-color: #b81111 !important;
            pointer-events: auto !important;
        }

        html body.tsp-open #${DELETE_IMAGE_BUTTON_ID},
        html body.gallery-open #${DELETE_IMAGE_BUTTON_ID},
        html body.stj-editor-open #${DELETE_IMAGE_BUTTON_ID},
        html body.variable-battle-active #${DELETE_IMAGE_BUTTON_ID} {
            display: none !important;
            pointer-events: none !important;
            opacity: 0 !important;
        }
    `;
    document.head.appendChild(style);
})();

    (function injectInputLockStyle() {
        if (document.getElementById('gic-input-lock-style')) return;
        const style = document.createElement('style');
        style.id = 'gic-input-lock-style';
        style.textContent = `
            body.${INPUT_LOCK_CLASS} #send_but {
                pointer-events: none !important;
                opacity: 0.4 !important;
                cursor: not-allowed !important;
            }
            body.${INPUT_LOCK_CLASS} .lbe-choice-item {
                pointer-events: none !important;
                opacity: 0.4 !important;
                cursor: not-allowed !important;
            }
            body.${INPUT_LOCK_CLASS} .game-start-choice {
                pointer-events: none !important;
                opacity: 0.4 !important;
                cursor: not-allowed !important;
            }
            body.${INPUT_LOCK_CLASS} #send_textarea {
                opacity: 0.7 !important;
            }
        `;
        document.head.appendChild(style);
    })();

    function lockUserInput(reason) {
        if (_inputLocked) return;
        _inputLocked = true;
        document.body.classList.add(INPUT_LOCK_CLASS);
        console.log(`[GIC] 🔒 入力ロック: ${reason || ''}`);
        if (_inputLockTimeout) clearTimeout(_inputLockTimeout);
        _inputLockTimeout = setTimeout(() => {
            if (_inputLocked) {
                console.warn('[GIC] 入力ロックが60秒経過したため強制解除');
                unlockUserInput('timeout');
            }
        }, 60000);
    }

    function unlockUserInput(reason) {
        if (!_inputLocked) return;
        _inputLocked = false;
        document.body.classList.remove(INPUT_LOCK_CLASS);
        if (_inputLockTimeout) {
            clearTimeout(_inputLockTimeout);
            _inputLockTimeout = null;
        }
        console.log(`[GIC] 🔓 入力ロック解除: ${reason || ''}`);
    }

    function setCombinedPrepActive(active) {
        _combinedPrepActive = !!active;
        console.log(`[GIC] 合体モード準備中: ${_combinedPrepActive}`);
    }

    // 入力ロック中の Enter をブロック
    document.addEventListener('keydown', (e) => {
        if (!_inputLocked) return;
        if (e.key !== 'Enter') return;
        if (e.target?.id !== 'send_textarea') return;
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);

// ============================================================
// ★ 逆引きマップを再構築
// ============================================================
function rebuildThumbReverseMap() {
    _imgThumbReverseMap.clear();
    for (const key of _imgThumbKnown) {
        const parts = key.split(':');
        const orig = parts.slice(1).join(':');
        const thumb = imageFileToThumbName(orig);
        if (thumb) _imgThumbReverseMap.set(thumb, orig);
    }
}

// ============================================================
// ★ 画像サムネイルマニフェストを localStorage から復元
// ============================================================
(function loadImgThumbManifest() {
    try {
        const raw = localStorage.getItem(IMG_THUMB_MANIFEST_KEY);
        if (!raw) return;
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) arr.forEach(k => _imgThumbKnown.add(k));
        rebuildThumbReverseMap();
        console.log(`[GIC] 画像サムネイルマニフェスト復元: ${_imgThumbKnown.size} 件 (逆引き ${_imgThumbReverseMap.size} 件)`);
    } catch (e) { /* ignore */ }
})();

// ============================================================
// ★ マニフェストから不正キー（動画サムネ・二重サムネ）を除去
// ============================================================
(function cleanupManifestInvalidKeys() {
    let removedCount = 0;
    for (const key of [..._imgThumbKnown]) {
        const parts = key.split(':');
        const fileName = parts.slice(1).join(':');
        if (fileName.endsWith('_thum.png') || fileName.endsWith('_img_thum.png')) {
            _imgThumbKnown.delete(key);
            removedCount++;
        }
    }
    if (removedCount > 0) {
        saveImgThumbManifest();
        console.log(`[GIC] 🧹 マニフェストから不正キー ${removedCount}件を削除`);
    }
})();

function saveImgThumbManifest() {
    try {
        localStorage.setItem(IMG_THUMB_MANIFEST_KEY, JSON.stringify([..._imgThumbKnown]));
        rebuildThumbReverseMap();
    } catch (e) { /* ignore */ }
}

function imageFileToThumbName(fileName) {
    if (!fileName || typeof fileName !== 'string') return null;
    if (fileName.endsWith('_thum.png') || fileName.endsWith('_img_thum.png')) return null;
    const m = fileName.match(/^(.+)\.(png|jpe?g|webp|gif|avif|bmp)$/i);
    if (!m) return null;
    return `${m[1]}${IMG_THUMB_SUFFIX}`;
}

function isImageThumbName(name) {
    return typeof name === 'string' && name.endsWith(IMG_THUMB_SUFFIX);
}

// ===== ユーティリティ =====
function isGeneratedImageMessage(message) {
    return Array.isArray(message?.extra?.media) &&
           message.extra.media.some(m => m.source === 'generated');
}

function extractImageUrl(message) {
    if (!Array.isArray(message?.extra?.media)) return null;
    const media = message.extra.media.find(m => m.source === 'generated');
    return media?.url || null;
}

function getMessageKey(message) {
    if (message?.send_date) return message.send_date;
    return `${message?.name || 'unknown'}_${(message?.mes || '').slice(0, 80)}`;
}

function markGeneratedMessagesInDom() {
    const context = getContext();
    if (!context?.chat) return;
    for (let i = 0; i < context.chat.length; i++) {
        const msg = context.chat[i];
        if (!isGeneratedImageMessage(msg)) continue;
        const el = document.querySelector(`.mes[mesid="${i}"]`);
        if (el && !el.classList.contains(HIDDEN_MES_CLASS)) {
            el.classList.add(HIDDEN_MES_CLASS);
        }
    }
}

function isTextStylingPanelOpen() {
    const panel = document.getElementById('text-styling-panel');
    if (!panel) return false;
    if (panel.classList.contains('hidden')) return false;
    const cs = getComputedStyle(panel);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    return true;
}

// ============================================================
// ★ 生成画像を「キャラ名_エントリキー_タイムスタンプ.ext」にリネーム
//
//   ST 本体の SD 拡張は キャラ名_YYYY-MM-DD@HHhMMmSSsMMMms.png で保存する。
//   gic_lorebook.js が /sd 実行前に保存した共有コンテキストの entryKey を
//   挿入して、後付けでリネームする。
//
//   処理順:
//     1. 旧ファイル取得（失敗 → 何もしない、次回リトライ）
//     2. 新ファイルアップロード（失敗 → 何もしない、次回リトライ）
//     3. message.extra.media[].url を新URLに更新（メモリ）
//     4. saveChat（失敗してもスルー、旧URLはまだ存在するので安全）
//     5. 旧ファイル削除（最後 - 失敗してもリネーム済みなので致命的でない）
// ============================================================
async function maybeRenameGeneratedImage(message, originalUrl) {
    if (!message || !originalUrl) return null;

    const startGen = typeof getGicSwitchGeneration === 'function' ? getGicSwitchGeneration() : 0;
    const currentChar = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';

    let urlPath = originalUrl.split('?')[0].split('#')[0];
    const urlParts = urlPath.split('/');
    if (urlParts.length < 2) return null;

    let charFolder, oldFileName;
    try {
        charFolder = decodeURIComponent(urlParts[urlParts.length - 2]);
        oldFileName = decodeURIComponent(urlParts[urlParts.length - 1]);
    } catch (e) {
        return null;
    }

    const ctx = window.GicLorebook?.getPendingGenerationContext?.();

    if (ctx?.prompt && ctx?.entryKey) {
        setImagePrompt(charFolder, oldFileName, ctx.prompt);
    }
    if (ctx?.negativePrompt && ctx?.entryKey) {
        setImageNegativePrompt(charFolder, oldFileName, ctx.negativePrompt);
    }

    if (!ctx || !ctx.entryKey) return null;
    if (Date.now() - (ctx.triggeredAt || 0) > 60000) return null;
    if (message.extra?.gicRenamed) return null;
    if (originalUrl.includes(`_${ctx.entryKey}_`)) return null;

    // 世代が変わっている、または別キャラへ切り替わっている場合は中断
    if (typeof isGicContextStillValid === 'function' && currentChar && !isGicContextStillValid(currentChar, startGen)) {
        return null;
    }
    if (currentChar && charFolder && charFolder !== currentChar) {
        console.debug(`[GIC] リネーム: キャラ不一致のためスキップ (${charFolder} !== ${currentChar})`);
        return null;
    }

    const m = oldFileName.match(
        /^(.+?)_(\d{4}-\d{2}-\d{2}@\d{2}h\d{2}m\d{2}s\d{3}ms)\.(png|jpg|jpeg|webp)$/i
    );
    if (!m) {
        console.debug(`[GIC] リネーム: パターン不一致 ${oldFileName}`);
        return null;
    }

    const [, baseName, timestamp, ext] = m;
    const newFileName = `${baseName}_${ctx.entryKey}_${timestamp}.${ext.toLowerCase()}`;
    if (newFileName === oldFileName) return null;

    const activeCharName = getCurrentCharacterName();
    if (activeCharName) {
        registerImageModelFromCurrentWorkflow(
            activeCharName,
            [oldFileName, newFileName].filter(Boolean)
        );
    }

    const oldPath = `/user/images/${charFolder}/${oldFileName}`;

    let blob;
    try {
        const resp = await fetch(oldPath);
        if (!resp.ok) {
            console.debug(`[GIC] リネーム: 旧ファイル取得失敗 ${oldFileName} (${resp.status})`);
            return null;
        }
        blob = await resp.blob();
    } catch (e) {
        console.warn('[GIC] リネーム: 旧ファイル取得エラー', e);
        return null;
    }

    if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charFolder, startGen)) {
        return null;
    }

    try {
        const dataUrl = await blobToBase64(blob);
        const base64Data = String(dataUrl).split(',')[1];
        const filenameNoExt = newFileName.replace(/\.[^.]+$/, '');
        const uploadResp = await fetch('/api/images/upload', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                image: base64Data,
                format: ext.toLowerCase(),
                filename: filenameNoExt,
                ch_name: charFolder,
            }),
        });
        if (!uploadResp.ok) {
            console.warn(`[GIC] リネーム: アップロード失敗 (${uploadResp.status})`);
            return null;
        }
    } catch (e) {
        console.warn('[GIC] リネーム: アップロードエラー', e);
        return null;
    }

    const newUrl = `/user/images/${charFolder}/${newFileName}`;
    try {
        if (Array.isArray(message.extra?.media)) {
            for (const media of message.extra.media) {
                if (media.url === originalUrl) media.url = newUrl;
            }
        }
        message.extra = message.extra || {};
        message.extra.gicRenamed = true;
    } catch (e) { /* ignore */ }

    try {
        await saveChat();
    } catch (e) {
        console.warn('[GIC] リネーム: saveChat 失敗', e);
    }

    try {
        await fetch('/api/images/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ path: `/user/images/${charFolder}/${oldFileName}` }),
        });
    } catch (e) {
        console.warn('[GIC] リネーム: 旧ファイル削除失敗', e);
    }

    // Blob URL を revoke してからキャッシュから削除
    try {
        _thumbExistCache.delete(oldPath);
        for (const cacheKey of [`${charFolder}:${oldFileName}`, `${charFolder}:${oldFileName}:imgthumb`]) {
            const cachedUrl = _imgBlobUrlCache.get(cacheKey);
            if (typeof cachedUrl === 'string' && cachedUrl.startsWith('blob:')) {
                try { URL.revokeObjectURL(cachedUrl); } catch (_) { /* ignore */ }
            }
            _imgBlobUrlCache.delete(cacheKey);
        }
        _imgThumbKnown.delete(`${charFolder}:${oldFileName}`);
    } catch (e) { /* ignore */ }

    if (ctx.prompt) {
        setImagePrompt(charFolder, newFileName, ctx.prompt);
        console.log(`[GIC] 📝 プロンプト保存: ${charFolder}/${newFileName}`);
    }
    if (ctx.negativePrompt) {
        setImageNegativePrompt(charFolder, newFileName, ctx.negativePrompt);
        console.log(`[GIC] 📝 ネガティブプロンプト保存: ${charFolder}/${newFileName}`);
    }
    registerImageModelFromCurrentWorkflow(charFolder, [oldFileName, newFileName].filter(Boolean));

    try { window.GicLorebook?.clearPendingGenerationContext?.(); } catch (e) { /* ignore */ }

    console.log(`[GIC] 📝 ファイル名変更: ${oldFileName} → ${newFileName}`);
    return newUrl;
}

async function scanForGeneratedImages() {
    const context = getContext();
    if (!context?.chat) return;

    // ── 最新の生成画像メッセージを探す ──
    let newest = null;
    let newestIdx = -1;
    for (let i = context.chat.length - 1; i >= 0; i--) {
        if (isGeneratedImageMessage(context.chat[i])) {
            newest = context.chat[i];
            newestIdx = i;
            break;
        }
    }
    if (!newest) {
        markGeneratedMessagesInDom();
        return;
    }

    const url = extractImageUrl(newest);
    if (!url) {
        markGeneratedMessagesInDom();
        return;
    }

    const key = getMessageKey(newest);
    const alreadyProcessed = processedMessageKeys.has(key);

    let finalUrl = url;

    if (!alreadyProcessed) {
        // ★ 生成コンテキストを先にキャプチャ
        //   （maybeRenameGeneratedImage の最後で clearPendingGenerationContext されるため）
        const genCtx = window.GicLorebook?.getPendingGenerationContext?.() || null;

        // ★ リネーム（未処理メッセージのみ）
        try {
            const renamedUrl = await maybeRenameGeneratedImage(newest, url);
            if (renamedUrl) finalUrl = renamedUrl;
        } catch (e) {
            console.warn('[GIC] リネーム処理でエラー:', e);
        }

        // ★ リネーム後の URL を保存
        lastGeneratedImageUrl = finalUrl;
        processedMessageKeys.add(key);

        // ★ 画像生成完了イベントを発火（セル自動登録用）
        if (genCtx?.entryKey) {
            const urlPath = finalUrl.split('?')[0].split('#')[0];
            let fileName = urlPath.split('/').pop();
            try { fileName = decodeURIComponent(fileName); } catch (e) { /* ignore */ }
            const charName = getCurrentCharacterName() || '';

            // ★ 合体モード: bag state で「未表示」扱いにマーク（flag=0）
            const fullPath = finalUrl.replace(/^\//, '');
            try {
                window.ImageDisplayExtension?.markGeneratedButNotShown?.(fullPath);
            } catch (e) { /* ignore */ }

            try {
                window.dispatchEvent(new CustomEvent('gic-image-generated-for-keyword', {
                    detail: { charName, entryKey: genCtx.entryKey, fileName }
                }));
                console.log(`[GIC] 📢 gic-image-generated-for-keyword: entryKey="${genCtx.entryKey}", fileName="${fileName}"`);
            } catch (e) { /* ignore */ }

            // ★ 登録完了イベントを発火（合体モードの待ち合わせ用）
            try {
                window.dispatchEvent(new CustomEvent('gic-image-registration-completed', {
                    detail: { charName, entryKey: genCtx.entryKey, fileName }
                }));
            } catch (e) { /* ignore */ }
        }
        // ── 合体モード: 生成画像の自動表示は行わない ──
        //     （image-display.js の pickAndShowCurrentKeyword が表示を担当）
        console.log(`[GIC] 合体モードのため生成画像の自動表示をスキップ: ${finalUrl}`);
        
        // ── 生成画像メッセージをシステム扱いにマーク ──
        if (!newest.is_system) {
            newest.is_system = true;
            try {
                await saveChat();
                printMessages();
            } catch (e) {
                console.error('[GIC] saveChat/printMessages エラー:', e);
            }
        }
    } else {
        // ── 既処理メッセージの追跡 ──
        lastGeneratedImageUrl = url;
    }

    // ── 最新より古い生成画像メッセージも処理済みとしてマーク ──
    for (let i = 0; i < newestIdx; i++) {
        const msg = context.chat[i];
        if (isGeneratedImageMessage(msg)) {
            processedMessageKeys.add(getMessageKey(msg));
        }
    }

    // ── 生成画像メッセージを DOM 上で非表示に ──
    markGeneratedMessagesInDom();
}

// ============================================================
// 🎨 を 💡 の真上に配置する。
//
// 優先順:
//   ① toggle 可視時: getBoundingClientRect()
//   ② toggle 非可視時: inline left/top
//   ③ ②が -9999px 等の未配置値: window.__cwToggleLastLeft/Top
//   ④ どれも無効: フォールバック（455px / calc(100vh - 160px)）
// ============================================================
function positionGalleryButton() {
    const galleryBtn = document.getElementById(GALLERY_BUTTON_ID);
    if (!galleryBtn) return;

    const toggleBtn = document.getElementById('toggle-chat-button');

    let toggleLeft = null;
    let toggleTop  = null;

    if (toggleBtn) {
        // ① 可視時
        const rect = toggleBtn.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 &&
            rect.left > 0 && rect.top > 0) {
            toggleLeft = rect.left;
            toggleTop  = rect.top;
        } else {
            // ② 非可視時: inline
            const inlineLeft = parseFloat(toggleBtn.style.getPropertyValue('left'));
            const inlineTop  = parseFloat(toggleBtn.style.getPropertyValue('top'));
            if (Number.isFinite(inlineLeft) && Number.isFinite(inlineTop) &&
                inlineLeft > 0 && inlineTop > 0) {
                toggleLeft = inlineLeft;
                toggleTop  = inlineTop;
            } else {
                // ③ グローバルキャッシュ
                const gL = window.__cwToggleLastLeft;
                const gT = window.__cwToggleLastTop;
                if (Number.isFinite(gL) && Number.isFinite(gT) &&
                    gL > 0 && gT > 0) {
                    toggleLeft = gL;
                    toggleTop  = gT;
                }
            }
        }
    }

    if (toggleLeft === null || toggleTop === null) {
        // ④ 完全フォールバック
        galleryBtn.style.setProperty('position', 'fixed', 'important');
        galleryBtn.style.setProperty('left', '455px', 'important');
        galleryBtn.style.setProperty('top', 'calc(100vh - 160px)', 'important');
        galleryBtn.style.setProperty('right', 'auto', 'important');
        galleryBtn.style.setProperty('bottom', 'auto', 'important');
        galleryBtn.style.setProperty('transform', 'none', 'important');
        positionStatusMessage();
        return;
    }

    // ★ ギャップを解像度スケーリング
    const S = window.S || ((px) => px);
    const gap = S(5);
    const btnW = galleryBtn.offsetWidth  || S(50);
    const btnH = galleryBtn.offsetHeight || S(50);

    let left = toggleLeft;
    let top  = toggleTop - btnH - gap;   // ← gap がスケール済み

    const margin = 4;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (left < margin) left = margin;
    if (left + btnW > vw - margin) left = vw - margin - btnW;
    if (top < margin) top = margin;
    if (top + btnH > vh - margin) top = vh - margin - btnH;

    galleryBtn.style.setProperty('position', 'fixed', 'important');
    galleryBtn.style.setProperty('left', Math.round(left) + 'px', 'important');
    galleryBtn.style.setProperty('top',  Math.round(top)  + 'px', 'important');
    galleryBtn.style.setProperty('right', 'auto', 'important');
    galleryBtn.style.setProperty('bottom', 'auto', 'important');
    galleryBtn.style.setProperty('transform', 'none', 'important');

    positionStatusMessage();
}

function isGalleryOpen() {
    const primary = document.getElementById('gallery');

    if (primary && primary.classList.contains('gic-page-switching')) {
        return true;
    }

    const now = performance.now();
    if (now - _galleryOpenCache.timestamp < GALLERY_OPEN_CACHE_TTL) {
        return _galleryOpenCache.value;
    }

    let result = false;

    if (primary) {
        const style = window.getComputedStyle(primary);
        if (style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            parseFloat(style.opacity) !== 0) {
            const rect = primary.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                result = true;
            }
        }
    }

    if (!result) {
        const candidates = document.querySelectorAll([
            '#gallery_container',
            '.gallery-container',
            '.gallery_container',
            '.gallery',
            '[data-gallery-container]',
            '.gallery-grid',
            '#gallery-grid',
        ].join(','));
        for (const el of candidates) {
            if (!el) continue;
            const style = window.getComputedStyle(el);
            if (style.display === 'none') continue;
            if (style.visibility === 'hidden') continue;
            if (parseFloat(style.opacity) === 0) continue;
            if (el.offsetParent === null && style.position !== 'fixed') continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            result = true;
            break;
        }
    }

    _galleryOpenCache = { value: result, timestamp: now };
    return result;
}

function dedupeGalleryElements() {
    const galleries = Array.from(document.querySelectorAll('#gallery'));
    if (galleries.length <= 1) return galleries[0] || null;

    let keep = galleries.find(g => {
        if (g.querySelector('.nGY2Gallery')) return true;
        if (g.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1').length > 0) return true;
        return false;
    });
    if (!keep) {
        keep = galleries[galleries.length - 1];
    }

    console.log(`[GIC] 🧹 #gallery が ${galleries.length} 個検出。1つを残して削除します`);

    for (const g of galleries) {
        if (g === keep) continue;
        try {
            // jQuery のイベントハンドラと data キャッシュも同時に破棄する。
            // ネイティブ remove() だけでは nanogallery2 のリスナーが残る。
            if (window.jQuery) window.jQuery(g).remove();
            else g.remove();
        } catch (e) { /* ignore */ }
    }

    return keep;
}

function setupGalleryDedupeObserver() {
    if (window.__gicGalleryDedupeObserverInstalled) return;
    window.__gicGalleryDedupeObserverInstalled = true;

    const observer = new MutationObserver((mutations) => {
        let foundNewGallery = false;
        for (const m of mutations) {
            if (m.type !== 'childList') continue;
            for (const node of m.addedNodes) {
                if (node.nodeType !== 1) continue;
                if (node.id === 'gallery') { foundNewGallery = true; break; }
                if (node.querySelector && node.querySelector('#gallery')) { foundNewGallery = true; break; }
            }
            if (foundNewGallery) break;
        }
        if (!foundNewGallery) return;

        // ★ ユーザー明示オープン時は、重複排除と即時同期を最優先で実行する
        //   （auto-close guard の hide を回避しつつ、150ms ポーリングを待たずに UI を整える）
        const userOpened = (typeof window.__gicIsUserOpened === 'function')
            ? window.__gicIsUserOpened() === true
            : false;

        // 重複排除は常に即座に実行（重複があるとレイアウトが崩れるため）
        try {
            dedupeGalleryElements();
        } catch (e) {
            console.warn('[GIC] 重複排除でエラー:', e);
        }

        // ★ 次のフレームで即座に UI を同期する
        //   （ポーリングの 150ms を待たずにギャラリーが正しく表示される）
        const syncNow = () => {
            try {
                applyGalleryWindowLayout();
                styleGalleryWindowCloseButton();
            } catch (e) {
                console.warn('[GIC] 重複排除後のスタイル再適用でエラー:', e);
            }
            if (userOpened) {
                try {
                    syncGalleryButtonVisibility();
                    applyGalleryLayout();
                    applyPageNumbers();
                } catch (e) {
                    console.warn('[GIC] ユーザーオープン時の即時同期でエラー:', e);
                }
            }
        };

        if (userOpened) {
            // ★ ユーザーオープン時は requestAnimationFrame で最速同期
            requestAnimationFrame(syncNow);
            // ★ 念のため setTimeout(0) でも再実行（レイアウト計算のタイミング差を吸収）
            setTimeout(syncNow, 0);
        } else {
            // programmatic オープン（warmUpGallery など）は少し遅延させて
            // 他の初期化処理と競合しないようにする
            setTimeout(syncNow, 50);
        }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    console.log('[GIC] 🧹 #gallery 重複排除オブザーバを設置しました（ユーザーオープン即時同期対応）');
}

// ============================================================
// ★ 動画サムネイル・キャッシュ機構
// ============================================================
function videoFileToThumbName(videoFileName) {
    if (!videoFileName || typeof videoFileName !== 'string') return null;
    const m = videoFileName.match(/^(.+)\.(mp4|webm)$/i);
    if (!m) return null;
    return `${m[1]}_${m[2].toLowerCase()}${THUMB_SUFFIX}`;
}

function isThumbFileName(name) {
    return typeof name === 'string' && name.endsWith(THUMB_SUFFIX);
}

async function checkFileExists(url, useCache = true) {
    if (useCache) {
        const c = _thumbExistCache.get(url);
        if (c && Date.now() - c.ts < THUMB_EXIST_CACHE_TTL_MS) return c.exists;
    }
    let exists = false;
    try {
        const resp = await fetch(url, { method: 'HEAD' });
        if (resp.ok) {
            const ct = (resp.headers.get('content-type') || '').toLowerCase();
            exists = !ct.includes('text/html');
        }
    } catch (e) { /* ignore */ }
    _thumbExistCache.set(url, { exists, ts: Date.now() });
    return exists;
}

async function generateVideoThumbnailBlob(videoUrl, size = getThumbnailSize(THUMB_BASE_SIZE)) {
    return new Promise((resolve) => {
        const video = document.createElement('video');
        video.preload = 'auto';
        video.muted = true;
        video.playsInline = true;
        video.setAttribute('muted', '');
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:100px;height:100px;opacity:0.01;pointer-events:none;';
        document.body.appendChild(video);

        let done = false;
        let frameExtracted = false;

        const cleanup = () => {
            try { video.pause(); } catch (e) { /* ignore */ }
            try { video.remove(); } catch (e) { /* ignore */ }
        };
        const finish = (r) => {
            if (done) return;
            done = true;
            cleanup();
            resolve(r);
        };

        const timeout = setTimeout(() => {
            console.warn(`[GIC] ❌ thumbnail gen timeout (${THUMB_GEN_TIMEOUT_MS}ms): ${videoUrl} (readyState=${video.readyState}, networkState=${video.networkState})`);
            finish(null);
        }, THUMB_GEN_TIMEOUT_MS);

        const extractFrame = () => {
            if (frameExtracted || done) return;
            frameExtracted = true;
            try {
                const vw = video.videoWidth || 0;
                const vh = video.videoHeight || 0;
                if (!vw || !vh) {
                    console.warn('[GIC] ❌ video dimensions are 0:', videoUrl, `(${vw}x${vh})`);
                    clearTimeout(timeout);
                    return finish(null);
                }
                const scale = Math.min(size / vw, size / vh);
                const w = Math.max(1, Math.round(vw * scale));
                const h = Math.max(1, Math.round(vh * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    console.warn('[GIC] ❌ canvas 2d context unavailable');
                    clearTimeout(timeout);
                    return finish(null);
                }
                ctx.drawImage(video, 0, 0, w, h);
                canvas.toBlob((blob) => {
                    clearTimeout(timeout);
                    if (!blob) {
                        console.warn('[GIC] ❌ canvas.toBlob returned null:', videoUrl);
                        return finish(null);
                    }
                    console.log(`[GIC] ✅ thumbnail generated: ${videoUrl} → ${w}x${h}, ${blob.size} bytes`);
                    finish(blob);
                }, 'image/png', 0.85);
            } catch (e) {
                console.warn('[GIC] ❌ extractFrame error:', e);
                clearTimeout(timeout);
                finish(null);
            }
        };

        video.addEventListener('loadeddata', () => {
            console.log(`[GIC] 📹 loadeddata: ${videoUrl}, readyState=${video.readyState}, duration=${video.duration}`);
            if (video.readyState >= 2) extractFrame();
        }, { once: true });

        video.addEventListener('canplay', () => {
            if (!frameExtracted) {
                console.log(`[GIC] 📹 canplay fallback: ${videoUrl}`);
                extractFrame();
            }
        }, { once: true });

        video.addEventListener('seeked', () => {
            if (!frameExtracted) {
                console.log(`[GIC] 📹 seeked fallback: ${videoUrl}`);
                extractFrame();
            }
        }, { once: true });

        video.addEventListener('error', () => {
            console.warn(`[GIC] ❌ video error: ${videoUrl}`, video.error?.code, video.error?.message);
            clearTimeout(timeout);
            finish(null);
        }, { once: true });

        video.src = videoUrl;
        try { video.load(); } catch (e) { /* ignore */ }
    });
}

// ============================================================
// ★ IndexedDB ベースの動画サムネイル永続キャッシュ
// ============================================================
function openThumbDB() {
    if (_thumbDbPromise) return _thumbDbPromise;
    _thumbDbPromise = new Promise((resolve, reject) => {
        try {
            const req = indexedDB.open(THUMB_DB_NAME, THUMB_DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(THUMB_DB_STORE)) {
                    db.createObjectStore(THUMB_DB_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => { _thumbDbPromise = null; reject(req.error); };
        } catch (e) {
            _thumbDbPromise = null;
            reject(e);
        }
    });
    return _thumbDbPromise;
}

const MAX_THUMB_BLOB_CACHE = 32;
const MAX_STATIC_FRAME_CACHE = 12;
const MAX_ANIMATED_MEDIA_CACHE = 24;

function isGicCharStillCurrent(charName, startGen = null) {
    if (!charName) return false;
    if (typeof startGen === 'number' && typeof getGicSwitchGeneration === 'function') {
        if (getGicSwitchGeneration() !== startGen) return false;
    }
    if (typeof isGicContextStillValid === 'function') {
        return isGicContextStillValid(charName, typeof startGen === 'number' ? startGen : undefined);
    }
    if (typeof getCurrentCharacterName === 'function') {
        const current = getCurrentCharacterName();
        if (current && current !== charName) return false;
    }
    return true;
}

async function _ensureImageThumbCached(origName, charName) {
    if (!origName || !charName) return null;
    const startGen = typeof getGicSwitchGeneration === 'function' ? getGicSwitchGeneration() : null;

    await ensureThumbCacheVersion();
    if (!isGicCharStillCurrent(charName, startGen)) return null;

    const cacheKey = `${charName}:${origName}:imgthumb`;
    if (_imgBlobUrlCache.has(cacheKey)) return _imgBlobUrlCache.get(cacheKey);

    try {
        const blob = await getImgFromDB(cacheKey);
        if (!isGicCharStillCurrent(charName, startGen)) return null;
        if (blob) {
            const url = URL.createObjectURL(blob);
            setBlobCacheWithEviction(_imgBlobUrlCache, cacheKey, url, typeof MAX_MEMORY_BLOB_CACHE === 'number' ? MAX_MEMORY_BLOB_CACHE : 48);
            return url;
        }
    } catch (e) { /* ignore */ }
    return null;
}

async function _ensureVideoThumbCached(videoFileName, charName) {
    await ensureThumbCacheVersion();
    const cacheKey = `${charName}:${videoFileName}`;
    const cached = _thumbUrlCache.get(cacheKey);
    if (cached) return cached;
    try {
        const blob = await getThumbFromDB(cacheKey);
        if (blob) {
            const url = URL.createObjectURL(blob);
            _thumbUrlCache.set(cacheKey, url);
            return url;
        }
    } catch (e) { /* ignore */ }
    return null;
}

async function getThumbFromDB(key) {
    try {
        const db = await openThumbDB();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(THUMB_DB_STORE, 'readonly');
            const req = tx.objectStore(THUMB_DB_STORE).get(key);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch (e) { return null; }
}

async function putThumbInDB(key, blob) {
    try {
        const db = await openThumbDB();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(THUMB_DB_STORE, 'readwrite');
            tx.objectStore(THUMB_DB_STORE).put(blob, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (e) { return false; }
}

async function deleteThumbFromDB(key) {
    try {
        const db = await openThumbDB();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(THUMB_DB_STORE, 'readwrite');
            tx.objectStore(THUMB_DB_STORE).delete(key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (e) { return false; }
}

async function clearAllThumbCache() {
    try {
        const db = await openThumbDB();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(THUMB_DB_STORE, 'readwrite');
            tx.objectStore(THUMB_DB_STORE).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
        _thumbUrlCache.clear();
        console.log('[GIC] 🧹 IndexedDB サムネイルキャッシュを全消去しました');
        return true;
    } catch (e) {
        console.warn('[GIC] サムネイルキャッシュ消去に失敗:', e);
        return false;
    }
}

async function getThumbCacheStats() {
    try {
        const db = await openThumbDB();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(THUMB_DB_STORE, 'readonly');
            const store = tx.objectStore(THUMB_DB_STORE);
            const keysReq = store.getAllKeys();
            const countReq = store.count();
            let keys = [], count = 0;
            keysReq.onsuccess = () => { keys = keysReq.result || []; };
            countReq.onsuccess = () => { count = countReq.result || 0; };
            tx.oncomplete = () => resolve({ count, keys });
            tx.onerror = () => reject(tx.error);
        });
    } catch (e) { return { count: 0, keys: [] }; }
}

// ============================================================
// ★ 通常画像用 IndexedDB blob キャッシュ
// ============================================================
function openImgDB() {
    if (_imgDbPromise) return _imgDbPromise;
    _imgDbPromise = new Promise((resolve, reject) => {
        try {
            const req = indexedDB.open(IMG_DB_NAME, IMG_DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(IMG_DB_STORE)) {
                    db.createObjectStore(IMG_DB_STORE);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => { _imgDbPromise = null; reject(req.error); };
        } catch (e) {
            _imgDbPromise = null;
            reject(e);
        }
    });
    return _imgDbPromise;
}

function ensureThumbCacheVersion() {
    if (_cacheVersionReadyPromise) return _cacheVersionReadyPromise;

    _cacheVersionReadyPromise = (async () => {
        const current = getThumbnailCacheVersion();
        let stored = null;
        try {
            stored = localStorage.getItem(THUMB_CACHE_VERSION_KEY);
        } catch (e) { /* ignore */ }

        if (stored === current) return;

        console.log(`[GIC] 🔄 サムネキャッシュバージョン変更: ${stored || '(none)'} → ${current}`);
        try {
            await clearAllThumbCache();
            await clearAllImageCache();
            try {
                localStorage.setItem(THUMB_CACHE_VERSION_KEY, current);
            } catch (e) { /* ignore */ }
            console.log('[GIC] ✅ 旧サムネキャッシュを全削除しました');
        } catch (e) {
            console.warn('[GIC] サムネキャッシュクリア失敗:', e);
        }
    })();

    return _cacheVersionReadyPromise;
}

// ============================================================
// ★ 特定キャラの画像キャッシュを全クリア（ギャラリー更新用）
//   ファイル名が同じでも中身が更新された場合に再取得させる
// ============================================================
function scheduleRevokeBlobUrl(url, delayMs = 30000) {
    if (!url || typeof url !== 'string' || !url.startsWith('blob:')) return;
    setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ }
    }, delayMs);
}

async function clearImageCacheForChar(charName) {
    if (!charName) return 0;
    try {
        const db = await openImgDB();
        const keys = await new Promise((resolve, reject) => {
            const tx = db.transaction(IMG_DB_STORE, 'readonly');
            const req = tx.objectStore(IMG_DB_STORE).getAllKeys();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
        const prefix = `${charName}:`;
        const toDelete = keys.filter(k => typeof k === 'string' && k.startsWith(prefix));
        if (toDelete.length === 0) return 0;
 
        await new Promise((resolve, reject) => {
            const tx = db.transaction(IMG_DB_STORE, 'readwrite');
            const store = tx.objectStore(IMG_DB_STORE);
            for (const k of toDelete) store.delete(k);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });

        for (const k of toDelete) {
            const url = _imgBlobUrlCache.get(k);
            if (url) {
                scheduleRevokeBlobUrl(url, 30000);
            }
            _imgBlobUrlCache.delete(k);
        }

        // 失敗記録もクリア（同じ名前で再取得できるようにする）
        _failedThumbs.clear();

        console.log(`[GIC] 🧹 画像キャッシュをクリア: ${charName} (${toDelete.length} 件)`);
        return toDelete.length;
    } catch (e) {
        console.warn('[GIC] clearImageCacheForChar error:', e);
        return 0;
    }
}

async function reopenGalleryAndWait(charName, { timeoutMs = 6000 } = {}) {
    closeGalleryProgrammatically();

    // 1. ギャラリーが完全に閉じる（または非表示になる）のを余裕を持って待つ
    await waitForCondition(
        () => {
            const g = document.getElementById('gallery');
            const switching = Boolean(g?.classList?.contains('gic-page-switching'));
            return !isGalleryOpen() && !switching;
        },
        { timeoutMs: 1800, intervalMs: 120 }
    );

    // クローズ処理と DOM / NanoGallery2 側の状態反映が落ち着くのを少し待つ
    await wait(140);

    if (typeof window.__gicMarkPendingReopen === 'function') {
        window.__gicMarkPendingReopen();
    }

    // 2. 再オープンを実行
    openGalleryFromGic(true);
    await wait(120);

    let isOpened = await waitForCondition(
        () => {
            const g = document.getElementById('gallery');
            if (!g) return false;
            const switching = Boolean(g.classList?.contains('gic-page-switching'));
            return isGalleryOpen() || switching;
        },
        { timeoutMs, intervalMs: 120 }
    );

    // 3. 開いていなければフラグ・キャッシュをリセットして再試行
    if (!isOpened) {
        console.warn('[GIC] ⚠️ ギャラリーの再オープンを検知できなかったため、状態をリセットして再試行します');
        if (typeof clearGalleryOpenInFlight === 'function') {
            clearGalleryOpenInFlight();
        }
        if (typeof _galleryOpenCache !== 'undefined') {
            _galleryOpenCache = { value: false, timestamp: 0 };
        }
        if (typeof lastGalleryStateForGic !== 'undefined') {
            lastGalleryStateForGic = null;
        }
        if (typeof window.__gicClearPendingReopen === 'function') {
            window.__gicClearPendingReopen();
        }

        await wait(150);
        openGalleryFromGic(true);
        await wait(120);

        isOpened = await waitForCondition(
            () => {
                const g = document.getElementById('gallery');
                if (!g) return false;
                const switching = Boolean(g.classList?.contains('gic-page-switching'));
                return isGalleryOpen() || switching;
            },
            { timeoutMs: 3500, intervalMs: 120 }
        );
    }

    // 4. それでも開いていない場合の最終セーフティネット（もう1回だけオープン試行）
    if (!isOpened && !isGalleryOpen()) {
        console.warn('[GIC] ⚠️ 再試行後も閉じたままのため、最終オープン処理を実行します');
        await wait(150);
        openGalleryFromGic(true);
        await wait(250);
        isOpened = isGalleryOpen();
    }

    if (typeof window.__gicMarkUserOpened === 'function') {
        window.__gicMarkUserOpened();
    }
    if (typeof window.__gicClearPendingReopen === 'function') {
        window.__gicClearPendingReopen();
    }

    // 5. サムネイルまたはページャ要素が現れるのを待つ（要素がまだでも再オープン自体は維持）
    await waitForCondition(
        () => {
            const g = document.getElementById('gallery');
            if (!g) return false;
            return g.querySelectorAll(
                '.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage'
            ).length > 0;
        },
        { timeoutMs: 2200, intervalMs: 120 }
    );

    await wait(100);
    return isOpened;
}

let _keywordFilterDebounceTimer = null;

function scheduleKeywordGalleryRefresh(refreshFn, delayMs = 350) {
    if (_keywordFilterDebounceTimer) {
        clearTimeout(_keywordFilterDebounceTimer);
        _keywordFilterDebounceTimer = null;
    }
    _keywordFilterDebounceTimer = setTimeout(async () => {
        _keywordFilterDebounceTimer = null;
        try {
            await refreshFn();
        } catch (err) {
            console.warn('[GIC] キーワード切替ギャラリー更新エラー:', err);
        }
    }, delayMs);
}

async function applyKeywordFilterGalleryOnly() {
    const charName = getCurrentCharacterName();
    if (!charName) {
        console.warn('[GIC] キャラクターが選択されていません');
        return false;
    }
    console.log(`[GIC] 🔄 キーワードフィルター専用リフレッシュ開始: ${charName}`);

    if (typeof markGallerySwitchActivity === 'function') {
        markGallerySwitchActivity();
    }

    if (typeof _gicBeginPreserveStjEditor === 'function') {
        _gicBeginPreserveStjEditor();
    }
    window.StjAutoExport?.suppress?.('applyKeywordFilterGalleryOnly');

    try {
        // 切替時の全件キャッシュ削除は行わず、既存キャッシュを再利用してメモリ急増を防ぐ
        try {
            _failedThumbs.clear();
            _staticFrameCache.clear();
            _animatedMediaCache.clear();
        } catch (e) { /* ignore */ }

        await wait(60);

        const reopened = await reopenGalleryAndWait(charName);
        if (!reopened && !isGalleryOpen()) {
            console.warn('[GIC] ⚠️ ギャラリー再起動が確認できなかったため、再度オープンを試みます');
            await wait(120);
            openGalleryFromGic(true);
            await wait(150);
        }

        _paginationSnapshot = { count: -1, since: 0, stable: true };
        _lastPagerSignature = '';
        _galleryTotalPagesCache = 0;
        applyPageNumbers();
        applyGalleryLayout();

        // 連続切替中は先読みを走らせず、ギャラリー表示中かつクールダウン経過後のみ実行
        if (typeof isGalleryOpen === 'function' && isGalleryOpen()) {
            if (typeof scheduleDebouncedGalleryPreload === 'function') {
                scheduleDebouncedGalleryPreload(1300);
            } else if (typeof preloadGalleryImagesInBackground === 'function') {
                preloadGalleryImagesInBackground().catch(() => {});
            }
        }

        console.log('[GIC] ✅ キーワードフィルター専用リフレッシュ完了 (STJEditor 保護維持・キャッシュ再利用)');
        return true;
    } catch (err) {
        console.warn('[GIC] applyKeywordFilterGalleryOnly error:', err);
        return false;
    } finally {
        if (typeof window.StjAutoExport?.suppressFor === 'function') {
            window.StjAutoExport.suppressFor(4000);
        }
        if (typeof window.StjAutoExport?.resume === 'function') {
            window.StjAutoExport.resume('applyKeywordFilterGalleryOnly');
        }
        if (typeof _gicEndPreserveStjEditor === 'function') {
            _gicEndPreserveStjEditor();
        }
    }
}

async function manualRefreshGallery() {
    const charName = getCurrentCharacterName();
    if (!charName) {
        console.warn('[GIC] キャラクターが選択されていません');
        return false;
    }
    console.log(`[GIC] 🔄 手動リフレッシュ開始: ${charName}`);

    // ★ ギャラリー閉→開に伴う STJEditor 再ロードでの PNG 出力を禁止
    if (typeof _gicBeginPreserveStjEditor === 'function') {
        _gicBeginPreserveStjEditor();
    }
    window.StjAutoExport?.suppress('manualRefreshGallery');
    try {
        return await _manualRefreshGalleryImpl(charName);
    } finally {
        window.StjAutoExport?.suppressFor(4000);
        window.StjAutoExport?.resume('manualRefreshGallery');
        if (typeof _gicEndPreserveStjEditor === 'function') {
            _gicEndPreserveStjEditor();
        }
    }
}

async function _manualRefreshGalleryImpl(charName) {
    const n = await clearImageCacheForChar(charName);
    console.log(`[GIC] 🧹 ${n} 件のキャッシュをクリア`);

    try {
        _failedThumbs.clear();
        _staticFrameCache.clear();
        _animatedMediaCache.clear();
    } catch (e) { /* ignore */ }

    const savedState = captureGalleryUiState();
    await reopenGalleryAndWait(charName);
    await restoreGalleryUiState(savedState);

    _paginationSnapshot = { count: -1, since: 0, stable: true };
    _lastPagerSignature = '';
    _galleryTotalPagesCache = 0;
    applyPageNumbers();
    applyGalleryLayout();

    if (
        typeof getCurrentCharacterName === 'function' &&
        getCurrentCharacterName() === charName &&
        (!isGalleryOpen || isGalleryOpen())
    ) {
        if (typeof scheduleDebouncedGalleryPreload === 'function') {
            scheduleDebouncedGalleryPreload(400);
        } else if (typeof preloadGalleryImagesInBackground === 'function') {
            preloadGalleryImagesInBackground().catch(() => {});
        }
    }

    console.log(`[GIC] ✅ 手動リフレッシュ完了: ${charName}`);
    return true;
}
async function getImgFromDB(key) {
    try {
        const db = await openImgDB();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(IMG_DB_STORE, 'readonly');
            const req = tx.objectStore(IMG_DB_STORE).get(key);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch (e) { return null; }
}

async function putImgInDB(key, blob) {
    try {
        const db = await openImgDB();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(IMG_DB_STORE, 'readwrite');
            tx.objectStore(IMG_DB_STORE).put(blob, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (e) { return false; }
}

async function clearAllImageCache() {
    try {
        const db = await openImgDB();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(IMG_DB_STORE, 'readwrite');
            tx.objectStore(IMG_DB_STORE).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
        _imgBlobUrlCache.forEach(url => {
            try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        });
        _imgBlobUrlCache.clear();
        _imgThumbKnown.clear();
        _imgThumbReverseMap.clear();
        _failedThumbs.clear();
        _staticFrameCache.clear();
        localStorage.removeItem(IMG_THUMB_MANIFEST_KEY);
        window.__gicCacheWarmedFor = null;
        console.log('[GIC] 🧹 画像 blob キャッシュを全消去しました');
        return true;
    } catch (e) {
        console.warn('[GIC] 画像キャッシュ消去に失敗:', e);
        return false;
    }
}

async function fetchAndCacheImage(charName, fileName) {
    if (!charName || !fileName) return null;
    const startGen = typeof getGicSwitchGeneration === 'function' ? getGicSwitchGeneration() : null;
    const cacheKey = `${charName}:${fileName}`;

    if (_imgBlobUrlCache.has(cacheKey)) {
        return _imgBlobUrlCache.get(cacheKey);
    }

    const cachedBlob = await getImgFromDB(cacheKey);
    if (!isGicCharStillCurrent(charName, startGen)) return null;
    if (cachedBlob) {
        const url = URL.createObjectURL(cachedBlob);
        setBlobCacheWithEviction(_imgBlobUrlCache, cacheKey, url, MAX_ORIGINAL_BLOB_CACHE);
        return url;
    }

    const url = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(fileName);
    try {
        const resp = await fetch(url, { cache: 'no-store' });
        if (!resp.ok) return null;
        const blob = await resp.blob();
        if (!isGicCharStillCurrent(charName, startGen)) return null;

        await putImgInDB(cacheKey, blob);
        if (!isGicCharStillCurrent(charName, startGen)) return null;

        const blobUrl = URL.createObjectURL(blob);
        setBlobCacheWithEviction(_imgBlobUrlCache, cacheKey, blobUrl, MAX_ORIGINAL_BLOB_CACHE);
        return blobUrl;
    } catch (e) {
        return null;
    }
}

function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

async function uploadThumbnailBlob(charName, blob, thumbName) {
    if (!blob || !thumbName || !charName) return false;
    try {
        const dataUrl = await blobToBase64(blob);
        const base64Data = String(dataUrl).split(',')[1];
        if (!base64Data) return false;

        const filenameNoExt = thumbName.replace(/\.png$/i, '');
        const resp = await fetch('/api/images/upload', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                image: base64Data,
                format: 'png',
                filename: filenameNoExt,
                ch_name: charName,
            }),
        });
        if (!resp.ok) {
            let text = '';
            try { text = await resp.text(); } catch (e) { /* ignore */ }
            console.warn(`[GIC] thumbnail upload failed: ${resp.status} body="${text.slice(0, 300)}"`);
            return false;
        }
        console.log(`[GIC] ✅ thumbnail uploaded: ${charName}/${thumbName}`);
        return true;
    } catch (e) {
        console.warn('[GIC] thumbnail upload error:', e);
        return false;
    }
}

async function ensureThumbnailForVideo(videoFileName, charName = getCurrentCharacterName()) {
    if (!videoFileName || !charName) return null;
    const startGen = typeof getGicSwitchGeneration === 'function' ? getGicSwitchGeneration() : null;

    await ensureThumbCacheVersion();
    if (!isGicCharStillCurrent(charName, startGen)) return null;

    const cacheKey = `${charName}:${videoFileName}`;

    if (_thumbUrlCache.has(cacheKey)) {
        const cached = _thumbUrlCache.get(cacheKey);
        if (cached) return cached;
        _thumbUrlCache.delete(cacheKey);
    }

    const cachedBlob = await getThumbFromDB(cacheKey);
    if (!isGicCharStillCurrent(charName, startGen)) return null;
    if (cachedBlob) {
        const url = URL.createObjectURL(cachedBlob);
        setBlobCacheWithEviction(_thumbUrlCache, cacheKey, url, MAX_THUMB_BLOB_CACHE);
        console.log(`[GIC] ⚡ thumbnail from IndexedDB: ${cacheKey}`);
        return url;
    }

    const videoUrl = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(videoFileName);
    console.log(`[GIC] 🎬 generating thumbnail: ${cacheKey}`);
    const blob = await generateVideoThumbnailBlob(videoUrl, getThumbnailSize(THUMB_BASE_SIZE));
    if (!blob || !isGicCharStillCurrent(charName, startGen)) {
        if (!blob) console.warn(`[GIC] ❌ thumbnail generation failed: ${cacheKey}`);
        return null;
    }

    const saved = await putThumbInDB(cacheKey, blob);
    if (!saved) console.warn(`[GIC] ⚠️ IndexedDB save failed: ${cacheKey}`);
    if (!isGicCharStillCurrent(charName, startGen)) return null;

    const url = URL.createObjectURL(blob);
    setBlobCacheWithEviction(_thumbUrlCache, cacheKey, url, MAX_THUMB_BLOB_CACHE);
    return url;
}

// ============================================================
// ★ 画像サムネイル（200x200）の生成・キャッシュ
//    ★ ディスク保存も行う（/api/images/list 置換に必須）
// ============================================================
async function generateImageThumbnailBlob(imageUrl, size = getThumbnailSize(IMG_THUMB_BASE_SIZE)) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            try {
                const vw = img.naturalWidth;
                const vh = img.naturalHeight;
                if (!vw || !vh) return resolve(null);

                const scale = Math.min(size / vw, size / vh);
                const w = Math.max(1, Math.round(vw * scale));
                const h = Math.max(1, Math.round(vh * scale));

                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                if (!ctx) return resolve(null);

                ctx.fillStyle = '#000';
                ctx.fillRect(0, 0, size, size);

                const offsetX = (size - w) / 2;
                const offsetY = (size - h) / 2;
                ctx.drawImage(img, offsetX, offsetY, w, h);

                canvas.toBlob((blob) => {
                    resolve(blob);
                }, 'image/png', 0.85);
            } catch (e) {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.src = imageUrl;
    });
}

// 1280px プレビューを生成する。正方形にせず、元のアスペクト比を維持する。
async function generatePreviewBlob(imageUrl, maxSize = 1024) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            try {
                const vw = img.naturalWidth;
                const vh = img.naturalHeight;
                if (!vw || !vh) return resolve(null);
                const scale = Math.min(1, maxSize / Math.max(vw, vh));
                const w = Math.max(1, Math.round(vw * scale));
                const h = Math.max(1, Math.round(vh * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx) return resolve(null);
                ctx.drawImage(img, 0, 0, w, h);
                const finish = (blob) => resolve(blob || null);
                canvas.toBlob((blob) => {
                    if (blob) return finish(blob);
                    canvas.toBlob(finish, 'image/png');
                }, 'image/webp', 0.82);
            } catch (e) {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.decoding = 'async';
        img.src = imageUrl;
    });
}

function ensurePreviewUrl(imageFileName, charName) {
    if (!imageFileName || !charName) return Promise.resolve(null);
    const key = `${charName}:${imageFileName}:preview1280`;
    if (_previewUrlCache.has(key)) return _ensurePreviewUrlImpl(imageFileName, charName);
    if (_previewInflight.has(key)) return _previewInflight.get(key);
    const p = _ensurePreviewUrlImpl(imageFileName, charName)
        .finally(() => { _previewInflight.delete(key); });
    _previewInflight.set(key, p);
    return p;
}

async function _ensurePreviewUrlImpl(imageFileName, charName) {
    if (!imageFileName || !charName) return null;
    const startGen = typeof getGicSwitchGeneration === 'function' ? getGicSwitchGeneration() : null;
    const knownFiles = _gicKnownFilesByChar.get(charName);
    if (knownFiles && !knownFiles.has(imageFileName)) return null;

    const cacheKey = `${charName}:${imageFileName}:preview1280`;
    if (_previewUrlCache.has(cacheKey)) {
        const url = _previewUrlCache.get(cacheKey);
        _previewUrlCache.delete(cacheKey);
        _previewUrlCache.set(cacheKey, url);
        return url;
    }

    let blob = null;
    try { blob = await getImgFromDB(cacheKey); } catch (e) { /* ignore */ }
    if (!blob) {
        const sourceUrl = _imgBlobUrlCache.get(`${charName}:${imageFileName}`)
            || ('/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(imageFileName));
        blob = await generatePreviewBlob(sourceUrl, 1280);
        if (blob) {
            try { await putImgInDB(cacheKey, blob); } catch (e) { /* ignore */ }
        }
    }
    if (!blob || !isGicCharStillCurrent(charName, startGen)) return null;

    const url = URL.createObjectURL(blob);
    _previewUrlCache.set(cacheKey, url);
    while (_previewUrlCache.size > MAX_PREVIEW_BLOB_CACHE) {
        const oldestKey = _previewUrlCache.keys().next().value;
        const oldUrl = _previewUrlCache.get(oldestKey);
        _previewUrlCache.delete(oldestKey);
        if (oldUrl) revokeTrackedBlobUrl(oldUrl, 1000);
    }
    return url;
}

async function ensureImageThumbnail(imageFileName, charName) {
    if (!imageFileName || !charName) return null;
    const startGen = typeof getGicSwitchGeneration === 'function' ? getGicSwitchGeneration() : null;

    await ensureThumbCacheVersion();
    if (!isGicCharStillCurrent(charName, startGen)) return null;

    if (imageFileName.endsWith('_thum.png') || imageFileName.endsWith('_img_thum.png')) {
        return null;
    }

    const manifestKey = `${charName}:${imageFileName}`;
    const cacheKey = `${charName}:${imageFileName}:imgthumb`;

    // 現在のキャラの実在一覧にないファイルは要求しない（切替直後の404多発防止）
    const knownFiles = _gicKnownFilesByChar.get(charName);
    if (knownFiles && !knownFiles.has(imageFileName)) return null;

    if (_imgBlobUrlCache.has(cacheKey)) {
        return _imgBlobUrlCache.get(cacheKey);
    }

    const cachedBlob = await getImgFromDB(cacheKey);
    if (!isGicCharStillCurrent(charName, startGen)) return null;
    if (cachedBlob) {
        const url = URL.createObjectURL(cachedBlob);
        setBlobCacheWithEviction(_imgBlobUrlCache, cacheKey, url, typeof MAX_MEMORY_BLOB_CACHE === 'number' ? MAX_MEMORY_BLOB_CACHE : 48);
        if (!_imgThumbKnown.has(manifestKey)) {
            _imgThumbKnown.add(manifestKey);
            saveImgThumbManifest();
        }
        return url;
    }

    const imageUrl = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(imageFileName);
    const blob = await generateImageThumbnailBlob(imageUrl, getThumbnailSize(IMG_THUMB_BASE_SIZE));
    if (!blob || !isGicCharStillCurrent(charName, startGen)) return null;

    await putImgInDB(cacheKey, blob);
    if (!isGicCharStillCurrent(charName, startGen)) return null;

    _imgThumbKnown.add(manifestKey);
    saveImgThumbManifest();

    const url = URL.createObjectURL(blob);
    setBlobCacheWithEviction(_imgBlobUrlCache, cacheKey, url, typeof MAX_MEMORY_BLOB_CACHE === 'number' ? MAX_MEMORY_BLOB_CACHE : 48);
    return url;
}

// ============================================================
// ★ 動画サムネイルに 🎬 バッジを付与
// ============================================================
function isVideoThumbnail(thumb) {
    if (!thumb) return false;
    const title = (thumb.getAttribute('title') || '').trim();

    if (title.endsWith('_img_thum.png')) return false;

    if (/_thum\.png$/i.test(title)) return true;
    if (thumb.querySelector('.gic-gallery-thumb-img')) return true;
    if (thumb.querySelector('video.gic-gallery-video')) return true;
    return false;
}

// ============================================================
// ★ アニメ GIF / APNG 判定
//   通常 GIF/PNG は除外し、アニメーションするものだけ true を返す
// ============================================================
const _animatedMediaCache = new Map();

// ============================================================
// ★ GIF フレーム数カウント（Image Descriptor 0x2C を数える）
//    >= 2 で アニメーション扱い
// ============================================================
function countGifFrames(bytes) {
    if (bytes.length < 13) return 0;
    const hdr = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
    if (hdr !== 'GIF87a' && hdr !== 'GIF89a') return 0;

    let pos = 6 + 7;
    const packed = bytes[10];
    if (packed & 0x80) {
        const size = 2 << (packed & 0x07);
        pos += 3 * size;
    }

    let frames = 0;
    while (pos < bytes.length) {
        const b = bytes[pos];

        if (b === 0x3B) break;                  // Trailer

        if (b === 0x21) {                       // Extension
            pos += 2;
            while (pos < bytes.length) {        // サブブロックをスキップ
                const len = bytes[pos];
                if (len === 0) { pos++; break; }
                pos += 1 + len;
            }
        } else if (b === 0x2C) {                // Image Descriptor
            frames++;
            if (frames >= 2) return frames;     // 早期終了
            pos++;
            if (pos + 9 > bytes.length) break;
            const localPacked = bytes[pos + 8];
            pos += 9;
            if (localPacked & 0x80) {           // Local Color Table
                const size = 2 << (localPacked & 0x07);
                pos += 3 * size;
            }
            pos++;                              // LZW min code size
            while (pos < bytes.length) {        // LZW サブブロック
                const len = bytes[pos];
                if (len === 0) { pos++; break; }
                pos += 1 + len;
            }
        } else {
            break;
        }
    }
    return frames;
}

function hasGifAnimation(bytes) {
    // ① フレーム数で判定（最も確実）
    if (countGifFrames(bytes) >= 2) return true;

    // ② フォールバック: ループ拡張ブロックの有無
    const n = Math.min(bytes.length, 4096);
    let str = '';
    for (let i = 0; i < n; i++) str += String.fromCharCode(bytes[i]);
    return str.includes('NETSCAPE2.0') || str.includes('ANIMEXTS1.0');
}

function hasApngChunk(bytes) {
    if (bytes.length < 8) return false;
    const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return false;

    // チャンク走査: IHDR → (acTL?) → IDAT
    let offset = 8;
    while (offset + 12 <= bytes.length) {
        const len = (bytes[offset] << 24) | (bytes[offset + 1] << 16) |
                    (bytes[offset + 2] << 8) | bytes[offset + 3];
        const type = String.fromCharCode(
            bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]
        );
        if (type === 'acTL') return true;   // アニメ制御チャンク
        if (type === 'IDAT') return false;  // acTL は IDAT より前
        offset += 12 + len;
    }
    return false;
}

// ============================================================
// ★ GIF / APNG の静止フレーム URL を取得（最初のフレームのみ）
//   JSON編集画面のサムネプレビューでアニメーションさせないため
//   - IndexedDB → メモリキャッシュ → サーバ の順で元画像を取得
//   - canvas に最初のフレームを描画して PNG 化
//   - 結果は Promise で永続キャッシュ
// ============================================================
const _staticFrameCache = new Map();

async function getStaticFrameUrl(fileName, charName) {
    if (!fileName || !charName) return null;
    if (!/\.(gif|png)$/i.test(fileName)) return null;
    const startGen = typeof getGicSwitchGeneration === 'function' ? getGicSwitchGeneration() : null;

    try {
        const animated = await isAnimatedImage(fileName, charName);
        if (!animated) return null;
    } catch (e) {
        return null;
    }

    if (!isGicCharStillCurrent(charName, startGen)) return null;

    const key = `${charName}:${fileName}`;
    if (_staticFrameCache.has(key)) {
        const existing = _staticFrameCache.get(key);
        _staticFrameCache.delete(key);
        _staticFrameCache.set(key, existing);
        return existing;
    }

    const promise = (async () => {
        let blob = null;

        try {
            blob = await getImgFromDB(key);
        } catch (e) { /* ignore */ }

        if (!blob) {
            const cachedUrl = _imgBlobUrlCache.get(key);
            if (cachedUrl) {
                try {
                    const resp = await fetch(cachedUrl);
                    if (resp.ok) blob = await resp.blob();
                } catch (e) { /* ignore */ }
            }
        }

        if (!blob && isGicCharStillCurrent(charName, startGen)) {
            try {
                const url = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(fileName);
                const resp = await fetch(url);
                if (resp.ok) blob = await resp.blob();
            } catch (e) { /* ignore */ }
        }

        if (!blob || !isGicCharStillCurrent(charName, startGen)) return null;

        const srcUrl = URL.createObjectURL(blob);
        try {
            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = reject;
                img.src = srcUrl;
            });

            const w = img.naturalWidth;
            const h = img.naturalHeight;
            if (!w || !h) return null;

            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            ctx.drawImage(img, 0, 0, w, h);

            const stillBlob = await new Promise(resolve =>
                canvas.toBlob(resolve, 'image/png', 0.92)
            );
            if (!stillBlob || !isGicCharStillCurrent(charName, startGen)) return null;
            return URL.createObjectURL(stillBlob);
        } catch (e) {
            return null;
        } finally {
            URL.revokeObjectURL(srcUrl);
        }
    })();

    _staticFrameCache.set(key, promise);
    while (_staticFrameCache.size > MAX_STATIC_FRAME_CACHE) {
        const oldestKey = _staticFrameCache.keys().next().value;
        const oldestPromise = _staticFrameCache.get(oldestKey);
        _staticFrameCache.delete(oldestKey);
        Promise.resolve(oldestPromise).then((oldUrl) => {
            if (typeof oldUrl === 'string') revokeBlobUrlSafely(oldUrl);
        }).catch(() => {});
    }
    return promise;
}
    
async function isAnimatedImage(fileName, charName) {
    if (!fileName || !charName) return false;
    if (!/\.(gif|png)$/i.test(fileName)) return false;

    const cacheKey = `${charName}:${fileName}`;
    if (_animatedMediaCache.has(cacheKey)) return _animatedMediaCache.get(cacheKey);

    const promise = (async () => {
        let blob = null;

        // ① IndexedDB の元画像 blob を優先
        try {
            blob = await getImgFromDB(cacheKey);
        } catch (e) { /* ignore */ }

        // ② メモリキャッシュ（blob URL）経由
        if (!blob && _imgBlobUrlCache.has(cacheKey)) {
            try {
                const resp = await fetch(_imgBlobUrlCache.get(cacheKey));
                if (resp.ok) blob = await resp.blob();
            } catch (e) { /* ignore */ }
        }

        // ③ サーバから直接取得（Range リクエストで先頭64KBのみ）
        if (!blob) {
            const knownFiles = _gicKnownFilesByChar.get(charName);
            if (knownFiles && !knownFiles.has(fileName)) return false;
            try {
                const url = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(fileName);
                const resp = await fetch(url, { headers: { 'Range': 'bytes=0-65535' } });
                if (resp.ok || resp.status === 206) {
                    blob = await resp.blob();
                }
            } catch (e) { /* ignore */ }
        }

        if (!blob) return false;

        // ★ 先頭64KBのみ読む（全体読み込みで183ファイル×500KBだと10秒近くかかる）
        const slice = blob.slice(0, 65536);
        const bytes = new Uint8Array(await slice.arrayBuffer());

        if (/\.png$/i.test(fileName)) return hasApngChunk(bytes);
        if (/\.gif$/i.test(fileName)) return hasGifAnimation(bytes);
        return false;
    })();

    _animatedMediaCache.set(cacheKey, promise);
    while (_animatedMediaCache.size > MAX_ANIMATED_MEDIA_CACHE) {
        const oldestKey = _animatedMediaCache.keys().next().value;
        _animatedMediaCache.delete(oldestKey);
    }
    return promise;
}

function applyVideoBadge(thumb, show) {
    if (!thumb) return;
    const badges = thumb.querySelectorAll('.gic-video-badge');
    if (show) {
        if (badges.length === 1) return;
        badges.forEach(el => el.remove());
        const cs = window.getComputedStyle(thumb);
        if (cs.position === 'static') {
            thumb.style.setProperty('position', 'relative', 'important');
        }
        const badge = document.createElement('div');
        badge.className = 'gic-video-badge';
        badge.textContent = '🎬';
        thumb.appendChild(badge);
    } else if (badges.length > 0) {
        badges.forEach(el => el.remove());
    }
}

async function syncVideoBadgeForThumb(thumb) {
    if (!thumb) return;
    const title = (thumb.getAttribute('title') || '').trim();
    if (!title) return;

    // ── 動画・動画サムネは無条件で 🎬 ──
    //   ※ _img_thum.png は画像サムネなので除外
    const isVid =
        isVideoFile(title) ||
        (/_thum\.png$/i.test(title) && !title.endsWith('_img_thum.png')) ||
        !!thumb.querySelector('.gic-gallery-thumb-img') ||
        !!thumb.querySelector('video.gic-gallery-video');

    if (isVid) {
        applyVideoBadge(thumb, true);
        return;
    }

    // ── 画像系: 元ファイルを解決してアニメ判定 ──
    const charName = getCurrentCharacterName();
    if (!charName) { applyVideoBadge(thumb, false); return; }

    const orig = resolveOriginalFileName(title) || title;
    if (!/\.(gif|png)$/i.test(orig)) {
        // アニメーションの可能性が低い拡張子はスキップ
        applyVideoBadge(thumb, false);
        return;
    }

    try {
        const animated = await isAnimatedImage(orig, charName);
        applyVideoBadge(thumb, animated);
    } catch (e) {
        applyVideoBadge(thumb, false);
    }
}

async function fetchCharacterImageList(charName) {
    if (!charName) return [];
    const baseFetch = window.__gicOriginalFetch || window.fetch;
    try {
        const resp = await baseFetch.call(window, '/api/images/list', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ folder: charName }),
        });
        if (!resp.ok) return [];
        const files = await resp.json();
        return Array.isArray(files)
            ? files.filter((f) => typeof f === 'string')
            : [];
    } catch (_) {
        return [];
    }
}

async function deleteServerImageFile(charName, fileName) {
    if (!charName || !fileName) return false;
    const baseFetch = window.__gicOriginalFetch || window.fetch;
    try {
        const resp = await baseFetch.call(window, '/api/images/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ path: `/user/images/${charName}/${fileName}` }),
        });
        return resp.ok;
    } catch (_) {
        return false;
    }
}


// ============================================================
// ★ サムネイルに「マッピングされたキーワード」を表示
//    image_display_extension の逆引き（ファイル名 → キーワード）で判定
// ============================================================
function buildKeywordReverseMap() {
    const map = new Map();
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        const ext = char?.data?.extensions?.image_display_extension;
        if (ext && typeof ext === 'object') {
            for (const [kw, val] of Object.entries(ext)) {
                if (kw === 'default' || kw === 'thumbnail') continue;
                const arr = Array.isArray(val) ? val : [val];
                for (const p of arr) {
                    if (typeof p !== 'string') continue;
                    let fn = p.split('/').pop().split('?')[0].split('#')[0];
                    try { fn = decodeURIComponent(fn); } catch (e) { /* ignore */ }
                    if (!map.has(fn)) {
                        map.set(fn, kw);
                    }
                }
            }
        }
    } catch (e) { /* ignore */ }
    return map;
}

function syncKeywordLabelForThumb(thumb, reverseMap) {
    if (!thumb || !reverseMap) return;
    const title = (thumb.getAttribute('title') || '').trim();
    let keyword = null;
    if (title) {
        const orig = resolveOriginalFileName(title) || title;
        keyword = reverseMap.get(orig) || reverseMap.get(title);
    }
    const existing = thumb.querySelector(':scope > .gic-keyword-label');
    
    if (!keyword) {
        if (existing) existing.remove();
        
        // ★ 修正: GIC_SHOW_ONLY_UNREGISTERED_IMAGES の判定を削除し、
        //   単に非表示フラグがあれば解除して表示に戻すようにする
        if (thumb.dataset.gicHiddenByKeyword === '1') {
            thumb.style.removeProperty('display');
            delete thumb.dataset.gicHiddenByKeyword;
        }
        return;
    }
    
    // 既に同じ内容なら何もしない（300ms 間隔の再描画でちらつかない）
    if (existing && existing.textContent === keyword) return;
    if (existing) existing.remove();
    
    const cs = window.getComputedStyle(thumb);
    if (cs.position === 'static') {
        thumb.style.setProperty('position', 'relative', 'important');
    }
    
    const label = document.createElement('div');
    label.className = 'gic-keyword-label';
    label.textContent = keyword;
    label.title = keyword;
    thumb.appendChild(label);
}

function scanAndSyncVideoBadges() {
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    const selector = '.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item';
    const reverseMap = buildKeywordReverseMap();
    gallery.querySelectorAll(selector).forEach(thumb => {
        syncVideoBadgeForThumb(thumb).catch(() => {});
        syncKeywordLabelForThumb(thumb, reverseMap);
    });
}

// ============================================================
// ★ サムネの background-image を「即座にブロック → blob 適用」
// ============================================================
function applyThumbnailBlobImmediately(thumb, blobUrl) {
    if (!thumb || !blobUrl) return;

    thumb.querySelectorAll('.nGY2TnImg, .nGY2TnImgBack, .nGY2TnImg2, .nGY2GThumbnailImg').forEach(el => {
        el.style.setProperty('background-image', 'none', 'important');
        el.style.setProperty('opacity', '0', 'important');
        if (el.tagName === 'IMG') {
            el.style.setProperty('display', 'none', 'important');
            el.style.setProperty('visibility', 'hidden', 'important');
            // ★ src を空にして 404 リクエストを抑止
            if (el.getAttribute('src') && !el.getAttribute('src').startsWith('data:')) {
                el.setAttribute('data-gic-orig-src', el.getAttribute('src'));
                el.removeAttribute('src');
            }
        }
    });

    thumb.querySelectorAll('.gic-gallery-image-cached').forEach(el => el.remove());

    const img = document.createElement('img');
    img.className = 'gic-gallery-image-cached';
    img.src = blobUrl;
    img.style.cssText =
        'position:absolute;top:0;left:0;width:100%;height:100%;' +
        'object-fit:contain;pointer-events:none;z-index:2;background:transparent;';
    thumb.appendChild(img);
}

async function processGalleryImageThumb(thumb, fileName, charName) {
    if (!thumb || !fileName || !charName) return;
    if (fileName.endsWith('_thum.png') || fileName.endsWith('_img_thum.png')) return;

    const thumbUrl = await ensureImageThumbnail(fileName, charName);

    if (!thumbUrl) {
        try {
            const origUrl = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(fileName);
            thumb.querySelectorAll('.nGY2TnImg, .nGY2TnImgBack').forEach(el => {
                el.style.setProperty('background-image', `url("${origUrl}")`, 'important');
                el.style.setProperty('opacity', '1', 'important');
            });
        } catch (e) { /* ignore */ }
        thumb.dataset.gicImageReady = '1';
        return;
    }

    applyThumbnailBlobImmediately(thumb, thumbUrl);
    thumb.dataset.gicImageReady = '1';
}

async function setupGalleryVideoThumbs() {
    if (_thumbProcessingActive) return;
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    const charName = getCurrentCharacterName();
    if (!charName) return;

    _thumbProcessingActive = true;
    try {
        try { scanAndSyncVideoBadges(); } catch (e) { /* ignore */ }

        const tasks = [];
        gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1').forEach(thumb => {
            const title = (thumb.getAttribute('title') || '').trim();
            if (!title) return;

            if (title.endsWith('_thum_img_thum.png')) return;

            if (isVideoFile(title)) {
                if (thumb.dataset.gicVideoReady === '1') return;
                thumb.dataset.gicVideoReady = '1';
                tasks.push({ type: 'video', thumb, title });
            } else if (/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(title)) {
                if (thumb.dataset.gicImageReady === '1') return;
                const orig = resolveOriginalFileName(title);
                if (!orig) return;
                tasks.push({ type: 'image', thumb, title: orig });
            }
        });
        if (tasks.length === 0) return;

        const queue = [...tasks];
        const workers = [];
        for (let i = 0; i < THUMB_CONCURRENCY; i++) {
            workers.push((async () => {
                while (queue.length > 0) {
                    const item = queue.shift();
                    if (!item) break;
                    try {
                        if (item.type === 'video') {
                            await processGalleryVideoThumb(item.thumb, item.title, charName);
                        } else {
                            await processGalleryImageThumb(item.thumb, item.title, charName);
                        }
                    } catch (e) {
                        console.warn('[GIC] gallery thumb error:', e);
                    }
                }
            })());
        }
        await Promise.all(workers);
    } finally {
        _thumbProcessingActive = false;
    }
}

async function processGalleryVideoThumb(thumb, videoFileName, charName) {
    thumb.querySelectorAll('video').forEach(v => {
        try { v.pause(); } catch (e) { /* ignore */ }
        v.remove();
    });

    const bgEls = thumb.querySelectorAll('.nGY2TnImg, .nGY2TnImgBack');
    bgEls.forEach(el => {
        el.dataset.gicOriginalOpacity = el.style.opacity || '';
        el.style.setProperty('opacity', '0', 'important');
    });

    const thumbUrl = await ensureThumbnailForVideo(videoFileName, charName);

    thumb.querySelectorAll('.gic-gallery-thumb-img, .gic-gallery-video').forEach(el => el.remove());

    if (thumbUrl) {
        const img = document.createElement('img');
        img.className = 'gic-gallery-thumb-img';
        img.src = thumbUrl;
        img.style.cssText =
            'position:absolute;top:0;left:0;width:100%;height:100%;' +
            'object-fit:contain;pointer-events:none;z-index:2;background:transparent;';
        thumb.appendChild(img);
        return;
    }

    // サムネ生成に失敗し、かつ現在キャラの実在一覧にも無い動画は読み込まない
    const knownFiles = _gicKnownFilesByChar.get(charName);
    if (knownFiles && !knownFiles.has(videoFileName)) return;

    const videoUrl = '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(videoFileName);
    const video = document.createElement('video');
    video.className = 'gic-gallery-video';
    video.src = videoUrl;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.style.cssText =
        'position:absolute;top:0;left:0;width:100%;height:100%;' +
        'object-fit:contain;pointer-events:none;z-index:2;background:transparent;';
    video.addEventListener('loadeddata', () => {
        try {
            if (Number.isFinite(video.duration) && video.duration > 0.1) {
                video.currentTime = Math.min(1, video.duration * 0.1);
            }
        } catch (e) { /* ignore */ }
    }, { once: true });
    thumb.appendChild(video);
}

const MAX_MEMORY_BLOB_CACHE = 8;
const MAX_BACKGROUND_PRELOAD = 4;
const MAX_ORIGINAL_BLOB_CACHE = 4;

function setMemoryBlobCache(key, url, targetCache = _imgBlobUrlCache) {
    if (!key || !url || !targetCache || typeof targetCache.set !== 'function') return;

    if (targetCache.has(key)) {
        const prevUrl = targetCache.get(key);
        targetCache.delete(key);
        if (prevUrl && prevUrl !== url) {
            if (typeof scheduleRevokeBlobUrl === 'function') {
                scheduleRevokeBlobUrl(prevUrl, 15000);
            } else if (typeof revokeBlobUrlSafely === 'function') {
                revokeBlobUrlSafely(prevUrl);
            }
        }
    }

    targetCache.set(key, url);

    const maxEntries = typeof MAX_MEMORY_BLOB_CACHE === 'number' ? MAX_MEMORY_BLOB_CACHE : 48;
    while (targetCache.size > maxEntries) {
        const oldestKey = targetCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestUrl = targetCache.get(oldestKey);
        targetCache.delete(oldestKey);
        if (oldestUrl) {
            if (typeof scheduleRevokeBlobUrl === 'function') {
                scheduleRevokeBlobUrl(oldestUrl, 15000);
            } else if (typeof revokeBlobUrlSafely === 'function') {
                revokeBlobUrlSafely(oldestUrl);
            }
        }
    }
}

const PRELOAD_SWITCH_COOLDOWN_MS = 1200;
let _lastCharOrFilterSwitchTime = 0;
let _preloadDebounceTimer = null;

function markGallerySwitchActivity() {
    _lastCharOrFilterSwitchTime = Date.now();
}

function scheduleDebouncedGalleryPreload(delayMs = 1200) {
    if (typeof _preloadDebounceTimer !== 'undefined' && _preloadDebounceTimer) {
        clearTimeout(_preloadDebounceTimer);
        _preloadDebounceTimer = null;
    }
    _preloadDebounceTimer = setTimeout(() => {
        _preloadDebounceTimer = null;
        if (typeof preloadGalleryImagesInBackground === 'function') {
            preloadGalleryImagesInBackground().catch(() => {});
        }
    }, delayMs);
}

let _gicSwitchGeneration = 0;
let _gicLastSwitchedCharName = '';

function bumpGicSwitchGeneration(reason = '') {
    _gicSwitchGeneration += 1;
    return _gicSwitchGeneration;
}

function getGicSwitchGeneration() {
    return _gicSwitchGeneration;
}

function isGicContextStillValid(expectedCharName, expectedGen) {
    if (typeof expectedGen === 'number' && expectedGen !== _gicSwitchGeneration) {
        return false;
    }
    if (expectedCharName && typeof getCurrentCharacterName === 'function') {
        const currentChar = getCurrentCharacterName();
        if (!currentChar || currentChar !== expectedCharName) {
            return false;
        }
    }
    return true;
}

/**
 * キャラ切替／チャット切替時に世代を進め、古い切替由来の進行中処理や失敗記録を無効化する
 */

function ensureGenerationForTargetChar(targetCharName, source = '') {
    if (targetCharName && targetCharName !== _gicLastSwitchedCharName) {
        return onCharacterOrChatSwitchedForGic(source || targetCharName, targetCharName);
    }
    return getGicSwitchGeneration();
}

function onCharacterOrChatSwitchedForGic(source = '', nextCharNameHint = '') {
    const currentChar =
        nextCharNameHint ||
        (typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '') ||
        '';

    const previousChar = _gicLastSwitchedCharName;
    const charChanged = Boolean(currentChar && currentChar !== previousChar);
    _gicLastSwitchedCharName = currentChar;

    const nextGen = bumpGicSwitchGeneration(source);

    if (typeof markGallerySwitchActivity === 'function') {
        markGallerySwitchActivity();
    }

    // 保留中の先読みデバウンスタイマーがあればキャンセル
    if (typeof _preloadDebounceTimer !== 'undefined' && _preloadDebounceTimer) {
        clearTimeout(_preloadDebounceTimer);
        _preloadDebounceTimer = null;
    }

    // キャラが変わった場合は古い失敗記録をクリアして別キャラの 404 履歴を引きずらない
    if (charChanged && typeof _failedThumbs !== 'undefined' && _failedThumbs && typeof _failedThumbs.clear === 'function') {
        _failedThumbs.clear();
    }

    if (charChanged && previousChar && typeof releaseGicMemoryForChar === 'function') {
        // 切替直後のDOM更新が終わってから、前キャラのBlob URLとメディア参照を解放
        setTimeout(() => {
            try { releaseGicMemoryForChar(previousChar); } catch (e) { /* ignore */ }
        }, 0);
    }

    return nextGen;
}

async function preloadGalleryImagesInBackground({ force = false } = {}) {
    if (_imgPreloading) return;

    const startGen = getGicSwitchGeneration();
    const charName = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';
    if (!charName) return;

    if (!force && typeof isGalleryOpen === 'function' && !isGalleryOpen()) {
        return;
    }
    if (!force && typeof _lastCharOrFilterSwitchTime !== 'undefined' && typeof PRELOAD_SWITCH_COOLDOWN_MS !== 'undefined') {
        if ((Date.now() - _lastCharOrFilterSwitchTime) < PRELOAD_SWITCH_COOLDOWN_MS) {
            return;
        }
    }

    _imgPreloading = true;
    try {
        const files = await fetchCharacterImageList(charName);
        if (!isGicContextStillValid(charName, startGen)) return;
        if (!Array.isArray(files) || files.length === 0) return;

        const images = files.filter(f =>
            typeof f === 'string' &&
            /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(f) &&
            !/_thum\.png$/i.test(f) &&
            !/_img_thum\.png$/i.test(f)
        );
        if (images.length === 0) return;

        const pendingImages = images.filter(f => {
            const origKey = `${charName}:${f}`;
            const thumbKey = `${charName}:${f}:imgthumb`;
            return !_imgBlobUrlCache.has(origKey) || !_imgBlobUrlCache.has(thumbKey);
        });
        if (pendingImages.length === 0) return;

        const limitedTargets = pendingImages.slice(0, MAX_BACKGROUND_PRELOAD);

        for (let i = 0; i < limitedTargets.length; i += IMG_PRELOAD_CHUNK) {
            if (!isGicContextStillValid(charName, startGen)) break;
            if (!force && typeof isGalleryOpen === 'function' && !isGalleryOpen()) break;

            const chunk = limitedTargets.slice(i, i + IMG_PRELOAD_CHUNK);
            await Promise.all(chunk.map(async f => {
                if (!isGicContextStillValid(charName, startGen)) return;
                const origKey = `${charName}:${f}`;
                const thumbKey = `${charName}:${f}:imgthumb`;
                if (!_imgBlobUrlCache.has(origKey)) {
                    await fetchAndCacheImage(charName, f);
                }
                if (!isGicContextStillValid(charName, startGen)) return;
                if (!_imgBlobUrlCache.has(thumbKey)) {
                    await ensureImageThumbnail(f, charName);
                }
            }));

            if (!isGicContextStillValid(charName, startGen)) break;
            await wait(IMG_PRELOAD_DELAY_MS);
        }
    } finally {
        _imgPreloading = false;
    }
}

// ============================================================
// ★ IndexedDB から全 blob を読み込み、メモリキャッシュに展開
// ============================================================
async function warmupImageMemoryCacheForChar(charName) {
    if (!charName) return;

    const startGen = typeof getGicSwitchGeneration === 'function'
        ? getGicSwitchGeneration()
        : 0;

    if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charName, startGen)) {
        return;
    }

    if (typeof ensureThumbCacheVersion === 'function') {
        await ensureThumbCacheVersion();
    }

    if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charName, startGen)) {
        return;
    }

    if (window.__gicCacheWarmedFor === charName) return;

    try {
        const db = await openImgDB();
        if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charName, startGen)) {
            return;
        }

        const keys = await new Promise((resolve, reject) => {
            const tx = db.transaction(IMG_DB_STORE, 'readonly');
            const req = tx.objectStore(IMG_DB_STORE).getAllKeys();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });

        if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charName, startGen)) {
            return;
        }

        const prefix = `${charName}:`;
        // サムネ優先、かつメモリキャッシュ上限（例: 48件）を超える一斉生成を抑制
        const maxWarmupItems = typeof MAX_MEMORY_BLOB_CACHE === 'number'
            ? Math.max(8, Math.min(MAX_MEMORY_BLOB_CACHE, 48))
            : 48;

        const matchingKeys = keys
            .filter(k => typeof k === 'string' && k.startsWith(prefix))
            // ギャラリー表示に必要なサムネイルだけを温める。
            // フル解像度の元画像を16件もBlobで保持すると数百MBになるため対象外。
            .filter(k => k.endsWith(':imgthumb'))
            .slice(0, maxWarmupItems);

        if (matchingKeys.length === 0) return;

        window.__gicCacheWarmedFor = charName;

        let loaded = 0;
        let thumbLoaded = 0;
        const WARMUP_CHUNK_SIZE = 8;

        for (let i = 0; i < matchingKeys.length; i += WARMUP_CHUNK_SIZE) {
            if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charName, startGen)) {
                return;
            }

            const chunk = matchingKeys.slice(i, i + WARMUP_CHUNK_SIZE);
            await Promise.all(chunk.map(async (key) => {
                if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charName, startGen)) {
                    return;
                }
                if (_imgBlobUrlCache.has(key)) return;

                try {
                    const blob = await new Promise((resolve, reject) => {
                        const tx = db.transaction(IMG_DB_STORE, 'readonly');
                        const req = tx.objectStore(IMG_DB_STORE).get(key);
                        req.onsuccess = () => resolve(req.result);
                        req.onerror = () => reject(req.error);
                    });

                    if (!blob) return;
                    if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(charName, startGen)) {
                        return;
                    }

                    setMemoryBlobCache(key, URL.createObjectURL(blob));
                    if (key.endsWith(':imgthumb')) thumbLoaded++;
                    else loaded++;
                } catch (e) { /* skip */ }
            }));

            if (typeof wait === 'function') {
                await wait(16);
            }
        }

        if (typeof isGicContextStillValid === 'function' && isGicContextStillValid(charName, startGen)) {
            console.log(`[GIC] 🔥 メモリキャッシュウォームアップ: ${charName} (元画像 ${loaded}件, サムネ ${thumbLoaded}件)`);
        }
    } catch (e) {
        console.warn('[GIC] メモリキャッシュウォームアップ失敗:', e);
    }
}

// ============================================================
// ★ <img src="..._thum.png"> の src を即座に無効化（404 防止）
//   ディスクに実体がない仮想名を指しているため、ブラウザが GET を
//   発行して 404 になるのを防ぐ。1x1 透明 GIF に差し替える。
// ============================================================
const GIC_TRANSPARENT_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

// ============================================================
// ★ MutationObserver でサムネ追加を即検知し、キャッシュがあれば即座に swap
//    ★ 失敗済みは _failedThumbs に記録し、無限リトライを防止
// ============================================================
function setupImmediateThumbCacheInterceptor() {
    if (window.__gicImmediateThumbCacheInstalled) return;
    window.__gicImmediateThumbCacheInstalled = true;

    const processing = new WeakSet();

    async function processThumb(thumb) {
        if (!thumb || processing.has(thumb)) return;

        const existing = thumb.querySelector('.gic-gallery-image-cached');
        if (existing && existing.src && existing.src.startsWith('blob:')) {
            thumb.dataset.gicImageReady = '1';
            return;
        }

        const title = (thumb.getAttribute('title') || '').trim();
        if (!title) return;

        if (_failedThumbs.has(title)) {
            thumb.dataset.gicImageReady = '1';
            return;
        }

        if (title.endsWith('_thum_img_thum.png')) return;

        const charName = getCurrentCharacterName();
        if (!charName) return;

        // ★ 動画サムネ (_thum.png) の処理
        const vm = title.match(/^(.+)_(mp4|webm)_thum\.png$/i);
        if (vm) {
            const videoFileName = `${vm[1]}.${vm[2].toLowerCase()}`;
            processing.add(thumb);
            try {
                const thumbUrl = await ensureThumbnailForVideo(videoFileName, charName);
                if (thumbUrl) {
                    applyThumbnailBlobImmediately(thumb, thumbUrl);
                } else {
                    _failedThumbs.add(title);
                }
                thumb.dataset.gicImageReady = '1';
            } catch (e) {
                console.warn('[GIC] processThumb (video) error:', e);
                thumb.dataset.gicImageReady = '1';
            } finally {
                processing.delete(thumb);
            }
            return;
        }

        // 画像サムネ
        if (isVideoFile(title)) return;

        const orig = resolveOriginalFileName(title);
        if (!orig) {
            thumb.dataset.gicImageReady = '1';
            return;
        }
        if (!/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(orig)) return;

        // 旧キャラのサムネイルが残っていても、現在キャラの一覧に無ければ触らない
        const knownFiles = _gicKnownFilesByChar.get(charName);
        if (knownFiles && !knownFiles.has(orig)) {
            thumb.dataset.gicImageReady = '1';
            return;
        }

        processing.add(thumb);
        try {
            const thumbUrl = await ensureImageThumbnail(orig, charName);
            if (thumbUrl) {
                applyThumbnailBlobImmediately(thumb, thumbUrl);
            } else {
                _failedThumbs.add(title);
            }
            thumb.dataset.gicImageReady = '1';
        } catch (e) {
            console.warn('[GIC] processThumb (image) error:', e);
        } finally {
            processing.delete(thumb);
        }
    }
    
    const childObserver = new MutationObserver(() => {
        const gallery = document.getElementById('gallery');
        if (!gallery) return;
        gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1').forEach(thumb => {
            processThumb(thumb);
        });
    });
    childObserver.observe(document.body, { childList: true, subtree: true });

    const styleObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
            if (m.type !== 'attributes' || m.attributeName !== 'style') continue;
            const el = m.target;
            if (!el.classList) continue;
            if (!el.classList.contains('nGY2TnImg') && !el.classList.contains('nGY2TnImgBack')) continue;

            const bg = el.style.backgroundImage;
            if (!bg) continue;
            if (!bg.includes('user/images/')) continue;
            if (bg.includes('_thum_img_thum.png')) continue;
            if (bg.includes('blob:')) continue;

            const thumb = el.closest('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item');
            if (!thumb) continue;

            const title = (thumb.getAttribute('title') || '').trim();
            if (!title) continue;
            if (isVideoFile(title)) continue;

            /* 失敗済みはスキップ */
            if (_failedThumbs.has(title)) continue;

            const orig = resolveOriginalFileName(title);
            if (!orig) continue;

            const charName = getCurrentCharacterName();
            if (!charName) continue;

            const cacheKey = `${charName}:${orig}:imgthumb`;
            const cachedUrl = _imgBlobUrlCache.get(cacheKey);

            if (cachedUrl) {
                el.style.setProperty('background-image', 'none', 'important');
                el.style.setProperty('opacity', '0', 'important');
                applyThumbnailBlobImmediately(thumb, cachedUrl);
                thumb.dataset.gicImageReady = '1';
            } else {
                el.style.setProperty('background-image', 'none', 'important');
                el.style.setProperty('opacity', '0', 'important');
                ensureImageThumbnail(orig, charName).then(url => {
                    if (url) {
                        applyThumbnailBlobImmediately(thumb, url);
                        thumb.dataset.gicImageReady = '1';
                    } else {
                        /* 元画像 404 → _img_thum.png の背景をそのまま使う */
                        _failedThumbs.add(title);
                        el.style.removeProperty('background-image');
                        el.style.removeProperty('opacity');
                        thumb.dataset.gicImageReady = '1';
                    }
                }).catch(() => {
                    _failedThumbs.add(title);
                    el.style.removeProperty('background-image');
                    el.style.removeProperty('opacity');
                    thumb.dataset.gicImageReady = '1';
                });
            }
        }
    });
    styleObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['style'],
        subtree: true
    });

    console.log('[GIC] ⚡ 画像サムネイル即時適用インターセプタを設置しました');
}

// ============================================================
// ★ サムネ hover 時の元画像プリロード
//   クリックより先に hover で元画像を取得しておくことで、
//   初回クリック時も即座に拡大ビューを表示できる
// ============================================================
let _lastHoverThumb = null;

// 拡大ビュー(.galleryImageDraggable)は #gallery の外(body直下)に作られるため、
// #gallery だけを監視する既存オブザーバでは検知できず、3秒ポーリングまで待たされていた。
// body 直下の追加を直接検知して、その場でレイアウトとプレビュー差し替えを行う。
function gicHandleNewPreview(panel) {
    if (!panel || !panel.isConnected) return;
    if (panel.dataset.gicFastHandled === '1') return;
    panel.dataset.gicFastHandled = '1';

    for (const el of getAllPreviews()) {
        if (el !== panel) closePreviewElement(el);
    }
    currentPreviewEl = panel;

    try { fitPreviewToViewport(panel); } catch (e) { /* ignore */ }
    try { updatePromptOverlay(panel); } catch (e) { /* ignore */ }
}

function installFastPreviewOpen() {
    if (window.__gicFastPreviewInstalled) return;
    window.__gicFastPreviewInstalled = true;

    const PREVIEW_CLASS = 'galleryImageDraggable';
    const THUMB_SEL = '.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item';

    const mo = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const n of m.addedNodes) {
                if (n.nodeType !== 1) continue;
                if (n.classList && n.classList.contains(PREVIEW_CLASS)) {
                    gicHandleNewPreview(n);
                } else if (m.target === document.body && n.querySelector) {
                    const p = n.querySelector('.' + PREVIEW_CLASS);
                    if (p) gicHandleNewPreview(p);
                }
            }
        }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    // 実クリックの起点を記録し、念のためフレーム単位で新規プレビューを探す（最大1.5秒）
    let pollToken = 0;
    const startPoll = () => {
        const token = ++pollToken;
        const t0 = performance.now();
        const tick = () => {
            if (token !== pollToken) return;
            const fresh = getAllPreviews().find(el => el.dataset.gicFastHandled !== '1');
            if (fresh) { gicHandleNewPreview(fresh); return; }
            if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    };

    document.addEventListener('pointerdown', (e) => {
        if (e.target?.closest?.(THUMB_SEL)) window.__gicPreviewT0 = performance.now();
    }, true);
    document.addEventListener('click', (e) => {
        if (e.target?.closest?.(THUMB_SEL)) startPoll();
    }, true);
}

function prefetchVisibleOriginalPreviews() {
    const charName = getCurrentCharacterName();
    const gallery = document.getElementById('gallery');
    if (!charName || !gallery) return;

    const knownFiles = _gicKnownFilesByChar.get(charName);
    const queue = [];
    const seen = new Set();

    gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item').forEach((thumb) => {
        if (queue.length >= 12) return;
        const title = (thumb.getAttribute('title') || '').trim();
        if (!title || isVideoFile(title)) return;
        const orig = resolveOriginalFileName(title);
        if (!orig || seen.has(orig)) return;
        if (!/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(orig)) return;
        if (knownFiles && !knownFiles.has(orig)) return;
        if (_previewUrlCache.has(`${charName}:${orig}:preview1280`)) return;
        seen.add(orig);
        queue.push(orig);
    });

    if (!queue.length) return;
    let index = 0;
    const worker = async () => {
        while (index < queue.length) {
            const orig = queue[index++];
            try { await ensurePreviewUrl(orig, charName); } catch (e) { /* ignore */ }
        }
    };
    Promise.all([worker(), worker(), worker(), worker()]).catch(() => {});
}

function setupHoverPreload() {
    if (window.__gicHoverPreloadInstalled) return;
    window.__gicHoverPreloadInstalled = true;

    document.addEventListener('mouseover', (e) => {
        const thumb = e.target?.closest?.('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item');
        if (thumb === _lastHoverThumb) return;
        _lastHoverThumb = thumb;
        if (!thumb) return;

        const title = (thumb.getAttribute('title') || '').trim();
        if (!title) return;
        if (isVideoFile(title)) return;

        const orig = resolveOriginalFileName(title);
        if (!orig) return;
        if (!/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(orig)) return;

        const charName = getCurrentCharacterName();
        if (!charName) return;

        // 既に1280pxプレビューがあればスキップ
        if (_previewUrlCache.has(`${charName}:${orig}:preview1280`)) return;

        // フル解像度は保持せず、1280pxプレビューだけを先に作る
        ensurePreviewUrl(orig, charName).catch(() => {});
    }, { passive: true });

    console.log('[GIC] 🖱️ サムネ hover 時の元画像先読みを開始しました');
}

// ============================================================
// ★ 既存ディスクサムネの一括削除（初回1回のみ、キャラクター別）
//   IndexedDB-only モードへ移行するため
// ============================================================
async function cleanupDiskThumbnailsOnce() {
    const charName = getCurrentCharacterName();
    if (!charName) return;

    const FLAG_KEY = `gic_disk_thumb_cleanup_v1_${charName}`;
    if (localStorage.getItem(FLAG_KEY) === 'done') return;

    console.log(`[GIC] 🧹 ディスクサムネイル一括削除開始: ${charName}`);

    try {
        const files = await fetchCharacterImageList(charName);
        if (files.length === 0) return;

        const toDelete = files.filter(f =>
            typeof f === 'string' && (
                f.endsWith(IMG_THUMB_SUFFIX) ||
                (f.endsWith('_thum.png') && !f.endsWith('_img_thum.png'))
            )
        );

        if (toDelete.length === 0) {
            console.log(`[GIC] ✅ 削除対象なし（フラグ設定）: ${charName}`);
            localStorage.setItem(FLAG_KEY, 'done');
            return;
        }

        console.log(`[GIC] 🧹 ${toDelete.length}件のディスクサムネイルを削除`);

        let removed = 0;
        for (const f of toDelete) {
            if (await deleteServerImageFile(charName, f)) {
                removed++;
            }
        }

        console.log(`[GIC] ✅ ディスクサムネイル削除完了: ${removed}/${toDelete.length}`);
        localStorage.setItem(FLAG_KEY, 'done');
    } catch (e) {
        console.warn('[GIC] ディスクサムネイル削除エラー:', e);
    }
}

// ============================================================
// ★ 不正な二重サムネイル (*_thum_img_thum.png) を一括削除
// ============================================================
async function cleanupInvalidImgThumbs() {
    const charName = getCurrentCharacterName();
    if (!charName) return { removed: 0 };

    let removed = 0;

    try {
        const files = await fetchCharacterImageList(charName);
        if (files.length === 0) return { removed: 0 };

        const invalid = files.filter(f =>
            typeof f === 'string' && f.match(/_thum_img_thum\.png$/i)
        );
        if (invalid.length === 0) return { removed: 0 };

        console.log(`[GIC] 🧹 不正な二重サムネイル ${invalid.length}件を削除します`);

        for (const f of invalid) {
            if (await deleteServerImageFile(charName, f)) {
                removed++;
                const imageFileName = f.slice(0, -'_img_thum.png'.length) + '.png';
                const cacheKey = `${charName}:${imageFileName}:imgthumb`;
                try {
                    const db = await openImgDB();
                    const tx = db.transaction(IMG_DB_STORE, 'readwrite');
                    tx.objectStore(IMG_DB_STORE).delete(cacheKey);
                } catch (e) { /* ignore */ }
            }
        }

        console.log(`[GIC] ✅ 不正サムネイル削除完了: ${removed}件`);
        return { removed };
    } catch (e) {
        console.warn('[GIC] 不正サムネイル削除エラー:', e);
        return { removed };
    }
}

// ============================================================
// ★ 孤立サムネ（元画像が削除済み）の一括削除
//    xxx_img_thum.png の元 xxx.(png|jpg|...) が存在しないものを削除
// ============================================================
async function cleanupOrphanThumbs() {
    const charName = getCurrentCharacterName();
    if (!charName) return { removed: 0 };

    let removed = 0;

    try {
        const files = await fetchCharacterImageList(charName);
        if (files.length === 0) return { removed: 0 };

        const set = new Set(files);
        const orphans = [];

        for (const f of files) {
            if (!f.endsWith(IMG_THUMB_SUFFIX)) continue;
            const base = f.slice(0, -IMG_THUMB_SUFFIX.length);
            const exists = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp']
                .some((ext) => set.has(`${base}.${ext}`));
            if (!exists) orphans.push(f);
        }

        if (orphans.length === 0) return { removed: 0 };

        console.log(`[GIC] 🧹 孤立サムネ ${orphans.length}件を削除します`);

        for (const f of orphans) {
            const deleted = await deleteServerImageFile(charName, f);
            if (deleted) {
                removed++;
                const base = f.slice(0, -IMG_THUMB_SUFFIX.length);
                for (const ext of ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp']) {
                    const cacheKey = `${charName}:${base}.${ext}:imgthumb`;
                    try {
                        const db = await openImgDB();
                        const tx = db.transaction(IMG_DB_STORE, 'readwrite');
                        tx.objectStore(IMG_DB_STORE).delete(cacheKey);
                    } catch (e) { /* ignore */ }
                }
            }
        }

        console.log(`[GIC] ✅ 孤立サムネイル削除完了: ${removed}件`);
        return { removed };
    } catch (e) {
        console.warn('[GIC] 孤立サムネイル削除エラー:', e);
        return { removed };
    }
}
// ============================================================
// ★ ギャラリーサムネイルの個別ドラッグ
// ============================================================
function setupGalleryDragToJson() {
    if (window.__gicGalleryDragInstalled) return;
    window.__gicGalleryDragInstalled = true;

    const GALLERY_THUMB_SELECTOR = '.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item';
    const DRAG_THRESHOLD = 5;

    let dragState = null;
    let ghostEl = null;
    let suppressClickUntil = 0;
    let driftRAF = null;
    let startRect = null;
    let startScroll = null;
    let isSimulatingClick = false;

    function getPathFromThumb(thumb) {
        if (!thumb) return null;

        const title = (thumb.getAttribute('title') || '').trim();
        if (title && !title.startsWith('data:')) {
            return urlToServerPath(title);
        }

        let url = thumb.getAttribute('data-ngsrc')
               || thumb.getAttribute('data-src')
               || thumb.getAttribute('data-image');
        if (url && url.startsWith('data:')) url = null;
        if (!url) {
            const img = thumb.querySelector('img');
            if (img) {
                url = img.getAttribute('data-src') || img.getAttribute('src');
                if (url && url.startsWith('data:')) url = null;
            }
        }
        if (!url) {
            const a = thumb.querySelector('a');
            if (a) {
                url = a.getAttribute('href');
                if (url && url.startsWith('data:')) url = null;
            }
        }
        return url ? urlToServerPath(url) : null;
    }

    function createGhost(thumb, x, y) {
        const w = thumb.offsetWidth || 100;
        const h = thumb.offsetHeight || 100;
        const imgEl = thumb.querySelector('.gic-gallery-thumb-img') || thumb.querySelector('.gic-gallery-image-cached') || thumb.querySelector('img');
        const videoEl = thumb.querySelector('video.gic-gallery-video');

        const ghost = document.createElement('div');
        ghost.id = 'gic-drag-ghost';
        ghost.style.cssText = `
            position: fixed;
            left: ${x - w / 2}px;
            top: ${y - h / 2}px;
            width: ${w}px;
            height: ${h}px;
            pointer-events: none;
            z-index: 2147483647;
            border: 3px solid #ffd54f;
            border-radius: 6px;
            box-shadow: 0 4px 16px rgba(0,0,0,0.6);
            overflow: hidden;
            opacity: 0.85;
            user-select: none;
            background: #000;
        `;
        if (imgEl) {
            const img = document.createElement('img');
            img.src = imgEl.currentSrc || imgEl.src;
            img.style.cssText = 'width:100%;height:100%;object-fit:contain;pointer-events:none;background:#000;';
            ghost.appendChild(img);
        } else if (videoEl) {
            const v = videoEl.cloneNode(true);
            v.style.cssText = 'width:100%;height:100%;object-fit:contain;pointer-events:none;background:#000;';
            ghost.appendChild(v);
        } else {
            ghost.style.backgroundColor = 'rgba(30,30,30,0.9)';
        }
        document.body.appendChild(ghost);
        return ghost;
    }

    function moveGhost(x, y) {
        if (!ghostEl) return;
        ghostEl.style.left = (x - ghostEl.offsetWidth / 2) + 'px';
        ghostEl.style.top = (y - ghostEl.offsetHeight / 2) + 'px';
    }

    function findDropCell(x, y) {
        if (typeof document.elementsFromPoint === 'function') {
            const elements = document.elementsFromPoint(x, y);
            for (const el of elements) {
                if (!el || !el.closest) continue;
                if (el.id === 'gic-drag-ghost') continue;
                const cell = el.closest('.stj-keyword-item, .stj-special-item');
                if (cell) return cell;
            }
        }
        const el = document.elementFromPoint(x, y);
        return el && el.closest ? el.closest('.stj-keyword-item, .stj-special-item') : null;
    }

    function startDriftWatch() {
        if (driftRAF) return;
        const g = document.getElementById('gallery');
        if (!g) return;
        const r = g.getBoundingClientRect();
        startRect = { left: r.left, top: r.top };
        const ng = g.querySelector('.nGY2Gallery');
        startScroll = ng ? { top: ng.scrollTop, left: ng.scrollLeft } : null;

        function check() {
            if (!dragState || !dragState.isDragging) { driftRAF = null; return; }
            const g2 = document.getElementById('gallery');
            if (!g2) { driftRAF = null; return; }
            const cur = g2.getBoundingClientRect();
            const dx = Math.abs(cur.left - startRect.left);
            const dy = Math.abs(cur.top - startRect.top);
            if (dx > 0.5 || dy > 0.5) {
                console.warn(`[GIC] gallery drift (Δx=${dx.toFixed(1)}, Δy=${dy.toFixed(1)}) → restore`);
                g2.style.setProperty('position', 'fixed', 'important');
                g2.style.setProperty('left', '0', 'important');
                g2.style.setProperty('top', '0', 'important');
                g2.style.setProperty('transform', 'none', 'important');
            }
            if (startScroll) {
                const ng2 = g2.querySelector('.nGY2Gallery');
                if (ng2) {
                    if (Math.abs(ng2.scrollTop - startScroll.top) > 2) ng2.scrollTop = startScroll.top;
                    if (Math.abs(ng2.scrollLeft - startScroll.left) > 2) ng2.scrollLeft = startScroll.left;
                }
            }
            driftRAF = requestAnimationFrame(check);
        }
        driftRAF = requestAnimationFrame(check);
    }

    function startPostDragWatch() {
        const gallery = document.getElementById('gallery');
        if (!gallery) return;
        const ngy2 = gallery.querySelector('.nGY2Gallery');
        const origScroll = ngy2 ? { top: ngy2.scrollTop, left: ngy2.scrollLeft } : null;
        const startTime = Date.now();

        function check() {
            if (Date.now() - startTime > 2000) return;
            if (window.__gicDragInProgress) return;
            const g = document.getElementById('gallery');
            if (!g) return;
            const cur = g.getBoundingClientRect();
            if (Math.abs(cur.left) > 1) {
                console.warn(`[GIC] post-drag gallery shift: Δx=${cur.left.toFixed(1)} → restore`);
                g.style.setProperty('position', 'fixed', 'important');
                g.style.setProperty('left', '0', 'important');
                g.style.setProperty('top', '0', 'important');
                g.style.setProperty('transform', 'none', 'important');
            }
            if (origScroll) {
                const n = g.querySelector('.nGY2Gallery');
                if (n) {
                    if (Math.abs(n.scrollTop - origScroll.top) > 2) n.scrollTop = origScroll.top;
                    if (Math.abs(n.scrollLeft - origScroll.left) > 2) n.scrollLeft = origScroll.left;
                }
            }
            requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
    }

    function cleanup(wasDragging) {
        if (ghostEl) { ghostEl.remove(); ghostEl = null; }
        dragState = null;
        startRect = null;
        startScroll = null;
        if (driftRAF) { cancelAnimationFrame(driftRAF); driftRAF = null; }

        window.__gicDragInProgress = false;
        window.__gicDragStartTime = 0;
        document.body.classList.remove('gic-dragging');

        document.querySelectorAll('.stj-drop-target').forEach(el => el.classList.remove('stj-drop-target'));

        if (wasDragging) {
            window.__gicNoLayoutUntil = Date.now() + 200;
            startPostDragWatch();
        }
    }

    function handleDrop(x, y) {
        if (!dragState) return;
        const cell = findDropCell(x, y);

        let paths = [dragState.path];
        if (_bulkDeleteMode && _bulkDeleteSelected.size > 0) {
            const selectedPaths = [];
            _bulkDeleteSelected.forEach(p => { if (p) selectedPaths.push(p); });
            if (selectedPaths.length > 0) paths = selectedPaths;
        }

        window.dispatchEvent(new CustomEvent('gic-drop-file', {
            detail: { paths, path: paths[0], cell, x, y }
        }));
    }

    function simulateClick(thumb, x, y) {
        if (!thumb) return;
        if (isSimulatingClick) return;
        isSimulatingClick = true;
        try {
            const img = thumb.querySelector('.gic-gallery-thumb-img') || thumb.querySelector('.gic-gallery-image-cached') || thumb.querySelector('img');
            const target = img || thumb;
            const opts = {
                bubbles: true,
                cancelable: true,
                view: window,
                clientX: x,
                clientY: y,
                button: 0,
            };
            target.dispatchEvent(new MouseEvent('mousedown', opts));
            target.dispatchEvent(new MouseEvent('mouseup', opts));
            target.dispatchEvent(new MouseEvent('click', opts));
        } catch (err) { /* ignore */ }
        isSimulatingClick = false;
    }

    function markThumb(thumb) {
        if (!thumb || thumb.dataset.gicDragReady === '1') return;
        thumb.dataset.gicDragReady = '1';
        thumb.setAttribute('draggable', 'false');
        thumb.querySelectorAll('img, a, video').forEach(el => {
            el.setAttribute('draggable', 'false');
            if (el.tagName === 'IMG') {
                el.style.pointerEvents = 'none';
            }
            try { el.style.webkitUserDrag = 'none'; } catch (_) { /* ignore */ }
        });
    }

    document.addEventListener('pointerdown', (e) => {
        if (isSimulatingClick) return;
        if (e.button !== 0) return;
        const gallery = document.getElementById('gallery');
        if (!gallery || !gallery.contains(e.target)) return;
        const thumb = e.target.closest(GALLERY_THUMB_SELECTOR);
        if (!thumb) return;
        const path = getPathFromThumb(thumb);
        if (!path) return;
        e.stopImmediatePropagation();
    }, true);

    document.addEventListener('mousedown', (e) => {
        if (isSimulatingClick) return;
        if (e.button !== 0) return;
        const gallery = document.getElementById('gallery');
        if (!gallery || !gallery.contains(e.target)) return;
        const thumb = e.target.closest(GALLERY_THUMB_SELECTOR);
        if (!thumb) return;
        const path = getPathFromThumb(thumb);
        if (!path) return;

        dragState = {
            startX: e.clientX,
            startY: e.clientY,
            thumb,
            path,
            isDragging: false
        };
        e.stopImmediatePropagation();
    }, true);

    document.addEventListener('mousemove', (e) => {
        if (isSimulatingClick) return;
        if (!dragState) return;

        if (e.buttons === 0) {
            console.warn('[GIC] stale dragState を検出（buttons=0）→ cleanup');
            const wasDragging = dragState.isDragging;
            cleanup(wasDragging);
            return;
        }

        if (!dragState.isDragging) {
            const dx = e.clientX - dragState.startX;
            const dy = e.clientY - dragState.startY;
            if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;

            e.stopImmediatePropagation();
            dragState.isDragging = true;
            ghostEl = createGhost(dragState.thumb, e.clientX, e.clientY);
            window.__gicDragInProgress = true;
            window.__gicDragStartTime = Date.now();
            document.body.classList.add('gic-dragging');
            startDriftWatch();
        } else {
            e.stopImmediatePropagation();
        }

        moveGhost(e.clientX, e.clientY);

        const cell = findDropCell(e.clientX, e.clientY);
        document.querySelectorAll('.stj-drop-target').forEach(el => {
            if (el !== cell) el.classList.remove('stj-drop-target');
        });
        if (cell) cell.classList.add('stj-drop-target');
    }, true);

    document.addEventListener('pointermove', (e) => {
        if (isSimulatingClick) return;
        if (!dragState || !dragState.isDragging) return;
        e.stopImmediatePropagation();
    }, true);

    document.addEventListener('mouseup', (e) => {
        if (isSimulatingClick) return;
        if (!dragState) return;

        const wasDragging = dragState.isDragging;
        const thumb = dragState.thumb;

        if (wasDragging) {
            e.stopImmediatePropagation();
            e.preventDefault();
            suppressClickUntil = Date.now() + 250;
            handleDrop(e.clientX, e.clientY);
        } else if (thumb) {
            e.stopImmediatePropagation();
            e.preventDefault();
            if (!_bulkDeleteMode) {
                const title = (thumb.getAttribute('title') || '').trim();
                let previewTitle = title;
                let isVid = isVideoFile(title);

                if (!isVid && title.match(/_thum\.png$/i) && !title.endsWith('_img_thum.png')) {
                    const m = title.match(/^(.+)_(mp4|webm)_thum\.png$/i);
                    if (m) {
                        previewTitle = `${m[1]}.${m[2].toLowerCase()}`;
                        isVid = true;
                    }
                }

                const charName = getCurrentCharacterName();
                window.__gicPendingPreview = (isVid && charName && previewTitle) ? {
                    title: previewTitle,
                    charName,
                } : null;
                simulateClick(thumb, e.clientX, e.clientY);
            }
        }
        cleanup(wasDragging);
    }, true);

    document.addEventListener('pointerup', (e) => {
        if (isSimulatingClick) return;
        if (!dragState) return;
        if (dragState.isDragging) e.stopImmediatePropagation();
    }, true);

    document.addEventListener('click', (e) => {
        if (isSimulatingClick) return;
        if (Date.now() < suppressClickUntil) {
            e.stopImmediatePropagation();
            e.preventDefault();
            console.log('[GIC] ドラッグ直後のクリックを抑止');
        }
    }, true);

    document.addEventListener('mousedown', (e) => {
        if (isSimulatingClick) return;
        if (Date.now() >= suppressClickUntil) return;
        if (e.target.closest && e.target.closest('.gic-pagination-pager')) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);

    document.addEventListener('dragstart', (e) => {
        const gallery = document.getElementById('gallery');
        if (gallery && gallery.contains(e.target)) {
            e.preventDefault();
            e.stopImmediatePropagation();
        }
    }, true);

    window.addEventListener('blur', () => {
        if (!dragState) return;
        console.warn('[GIC] window blur → stale dragState を cleanup');
        const wasDragging = dragState.isDragging;
        cleanup(wasDragging);
    });

    window.addEventListener('pointercancel', () => {
        if (!dragState) return;
        console.warn('[GIC] pointercancel → cleanup');
        const wasDragging = dragState.isDragging;
        cleanup(wasDragging);
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) return;
        if (!dragState) return;
        console.warn('[GIC] visibilitychange(hidden) → cleanup');
        const wasDragging = dragState.isDragging;
        cleanup(wasDragging);
    });

    function scanAndMarkAll() {
        const gallery = document.getElementById('gallery');
        if (!gallery) return;
        gallery.querySelectorAll(GALLERY_THUMB_SELECTOR).forEach(markThumb);
    }

    const scheduleMarkAll = createDebouncedTask(scanAndMarkAll, 120);
    const observer = new MutationObserver(() => {
        if (document.getElementById('gallery')) scheduleMarkAll();
    });
    observer.observe(document.body, { childList: true, subtree: true });

    if (!window.__gicDragMarkFallbackTimer) {
        window.__gicDragMarkFallbackTimer = setInterval(() => {
            if (document.getElementById('gallery')) scanAndMarkAll();
        }, 2500);
    }

    console.log('[GIC] 🖼️ ギャラリーサムネイルの個別ドラッグを有効化しました（nGY2完全遮断モード・再帰防止）');
}

function getAllPreviews() {
    const selector = GALLERY_PREVIEW_SELECTORS.join(', ');
    return Array.from(document.querySelectorAll(selector));
}

// ============================================================
// ★ 拡大ビュー用プロンプトオーバーレイ
// ============================================================
const PROMPT_OVERLAY_CLASS = 'gic-prompt-overlay';
const PROMPT_PANEL_CLASS = 'gic-prompt-panel';
const PROMPT_COPY_BTN_CLASS = 'gic-prompt-copy';

// ============================================================
// ★ 画面下部に大きく表示するトースト
//   登録解除メッセージなど、ユーザーに確実に気づいてほしい通知用。
// ============================================================
function showBottomToast(message, options = {}) {
    const { durationMs = 2500, type = 'success' } = options;

    const existing = document.getElementById('gic-bottom-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'gic-bottom-toast';
    toast.textContent = message;

    const bgColor = type === 'error'
        ? '#c53030'
        : (type === 'warning' ? '#b7791f' : '#38a169');

    Object.assign(toast.style, {
        position: 'fixed',
        bottom: '120px',
        left: '50%',
        transform: 'translateX(-50%) translateY(20px)',
        padding: '20px 48px',
        backgroundColor: bgColor,
        color: '#ffffff',
        fontSize: '28px',
        fontWeight: 'bold',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
        borderRadius: '12px',
        boxShadow: '0 8px 32px rgba(0, 0, 0, 0.7), 0 0 0 2px rgba(255, 255, 255, 0.3)',
        zIndex: '2147483647',
        pointerEvents: 'none',
        transition: 'opacity 0.3s ease, transform 0.3s ease',
        opacity: '0',
        textAlign: 'center',
        whiteSpace: 'nowrap',
        letterSpacing: '0.05em',
        textShadow: '0 2px 4px rgba(0, 0, 0, 0.5)',
        boxSizing: 'border-box',
    });

    document.body.appendChild(toast);

    requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateX(-50%) translateY(0)';
    });

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(20px)';
        setTimeout(() => toast.remove(), 350);
    }, durationMs);
}

function createPromptOverlay(container) {
    if (!container) return null;
    const existing = container.querySelector('.' + PROMPT_OVERLAY_CLASS);
    if (existing) return existing;

    const overlay = document.createElement('div');
    overlay.className = PROMPT_OVERLAY_CLASS;
    overlay.style.cssText = [
        'position: absolute;',
        'bottom: 8px;',
        'left: 8px;',
        'right: auto;',
        'transform: none;',
        'width: max-content;',
        'max-width: min(700px, 100% - 16px);',
        'display: flex;',
        'flex-direction: column;',
        'gap: 6px;',
        'z-index: 15001;',
        'box-sizing: border-box;',
        'align-items: flex-start;',
    ].join(' ');

    const makeRow = (className) => {
        const row = document.createElement('div');
        row.className = className;
        row.style.cssText = [
            'display: flex;',
            'flex-wrap: wrap;',
            'align-items: center;',
            'gap: 8px;',
            'max-width: 100%;',
            'box-sizing: border-box;',
        ].join(' ');
        return row;
    };

    const makeBadge = (className, text) => {
        const badge = document.createElement('div');
        badge.className = className;
        badge.textContent = text;
        badge.style.cssText = [
            'flex: 0 0 auto;',
            'padding: 6px 12px;',
            'background: rgb(68, 68, 68);',
            'color: rgb(255, 255, 255);',
            'border: 1px solid rgb(102, 102, 102);',
            'border-radius: 4px;',
            'font-size: calc(var(--exp-scale, 1) * 12px);',
            'font-family: inherit;',
            'pointer-events: none;',
            'user-select: none;',
        ].join(' ');
        return badge;
    };

    // 1. キーワード行：[キーワード] キーワード文字列
    const keywordRow = makeRow('gic-keyword-row');
    const keywordLabelBtn = makeBadge('gic-keyword-label-btn', 'キーワード');

    const keywordText = document.createElement('div');
    keywordText.className = 'gic-keyword-text';
    keywordText.style.cssText = [
        'padding: 4px 10px;',
        'background: rgb(0, 0, 0);',
        'color: rgb(255, 255, 255);',
        'border: 2px solid rgb(0, 0, 0);',
        'border-radius: 4px;',
        'font-size: 16px;',
        'font-weight: bold;',
        'font-family: inherit;',
        'pointer-events: none;',
        'user-select: none;',
        'max-width: 100%;',
        'word-break: break-word;',
        'line-height: 1.3;',
        'box-sizing: border-box;',
    ].join(' ');

    keywordRow.appendChild(keywordLabelBtn);
    keywordRow.appendChild(keywordText);

    // 2. 解像度行：[解像度] 解像度情報
    const resolutionRow = makeRow('gic-resolution-row');
    const resolutionLabelBtn = makeBadge('gic-resolution-label-btn', '解像度');

    const resolutionText = document.createElement('div');
    resolutionText.className = 'gic-resolution-text';
    resolutionText.style.cssText = [
        'padding: 4px 10px;',
        'background: rgba(0, 0, 0, 0.85);',
        'color: rgb(220, 240, 255);',
        'border: 1px solid rgb(85, 85, 85);',
        'border-radius: 4px;',
        'font-size: calc(var(--exp-scale, 1) * 14px);',
        'font-weight: bold;',
        'font-family: monospace;',
        'pointer-events: none;',
        'user-select: none;',
        'line-height: 1.3;',
        'box-sizing: border-box;',
    ].join(' ');

    resolutionRow.appendChild(resolutionLabelBtn);
    resolutionRow.appendChild(resolutionText);

    // 2.5. モデル行：[Model] モデルファイル名
    const modelRow = makeRow('gic-model-row');
    const modelLabelBtn = makeBadge('gic-model-label-btn', 'Model');

    const modelText = document.createElement('div');
    modelText.className = 'gic-model-text';
    modelText.style.cssText = [
        'padding: 4px 10px;',
        'background: rgba(0, 0, 0, 0.85);',
        'color: rgb(220, 240, 255);',
        'border: 1px solid rgb(85, 85, 85);',
        'border-radius: 4px;',
        'font-size: calc(var(--exp-scale, 1) * 14px);',
        'font-weight: bold;',
        'font-family: monospace;',
        'pointer-events: none;',
        'user-select: none;',
        'line-height: 1.3;',
        'max-width: 100%;',
        'word-break: break-all;',
        'box-sizing: border-box;',
    ].join(' ');

    modelRow.appendChild(modelLabelBtn);
    modelRow.appendChild(modelText);
    
    // 3. 操作ボタン行
    const copyRow = document.createElement('div');
    copyRow.className = 'gic-copy-row';
    copyRow.style.cssText = [
        'display: flex;',
        'flex-wrap: wrap;',
        'gap: 6px;',
        'align-items: flex-start;',
        'pointer-events: auto;',
        'align-self: flex-start;',
    ].join(' ');

    const makeBtn = (className, label, bgColor = 'rgb(68, 68, 68)') => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = className;
        btn.textContent = label;
        btn.style.cssText = [
            'padding: 6px 12px;',
            `background: ${bgColor};`,
            'color: rgb(255, 255, 255);',
            'border: 1px solid rgb(102, 102, 102);',
            'border-radius: 4px;',
            'cursor: pointer;',
            'font-size: calc(var(--exp-scale, 1) * 12px);',
            'font-family: inherit;',
            'pointer-events: auto;',
        ].join(' ');
        return btn;
    };

    const promptCopyBtn = makeBtn('gic-prompt-copy', 'プロンプトをコピー');
    const negCopyBtn = makeBtn('gic-negative-prompt-copy', 'ネガティブをコピー');
    const bothCopyBtn = makeBtn('gic-both-prompt-copy', '両方コピー');
    const reuseBtn = makeBtn('gic-reuse-prompt-btn', '再利用', 'rgb(45, 95, 135)');

    bindOverlayButton(promptCopyBtn, () => {
        const p = overlay.dataset.gicPrompt || '';
        copyTextWithFeedback(p, 'プロンプトをコピーしました');
    });

    bindOverlayButton(negCopyBtn, () => {
        const n = overlay.dataset.gicNegPrompt || '';
        copyTextWithFeedback(n, 'ネガティブプロンプトをコピーしました');
    });

    bindOverlayButton(bothCopyBtn, () => {
        const p = overlay.dataset.gicPrompt || '';
        const n = overlay.dataset.gicNegPrompt || '';
        const combined = [p, n].filter(Boolean).join('\n\n[Negative Prompt]\n');
        copyTextWithFeedback(combined, 'プロンプトとネガティブをコピーしました');
    });

    bindOverlayButton(reuseBtn, () => {
        const modal = document.querySelector('#stj_cell_modal.visible');
        if (modal) {
            const templateSelect = modal.querySelector('select.lbe-template-select');
            if (templateSelect && templateSelect.value === 'random') {
                showGicCopyToast('templateランダム、再利用不可能', true);
                return;
            }
        }
        const p = overlay.dataset.gicPrompt || '';
        const n = overlay.dataset.gicNegPrompt || '';
        const w = Number(overlay.dataset.gicResWidth || 0);
        const h = Number(overlay.dataset.gicResHeight || 0);
        applyReusePromptToModal(overlay, p, n, w, h);
    });

    copyRow.appendChild(promptCopyBtn);
    copyRow.appendChild(negCopyBtn);
    copyRow.appendChild(bothCopyBtn);
    copyRow.appendChild(reuseBtn);

    // 4. プロンプト & ネガティブプロンプト表示欄
    const promptPanel = document.createElement('div');
    promptPanel.className = 'gic-prompt-panel';
    promptPanel.style.cssText = [
        'background: rgba(0, 0, 0, 0.88);',
        'color: rgb(255, 255, 255);',
        'padding: 10px 12px;',
        'border-radius: 4px;',
        'font-size: 12px;',
        'font-family: monospace;',
        'white-space: pre-wrap;',
        'word-break: break-word;',
        'overflow-wrap: anywhere;',
        'border: 1px solid rgb(85, 85, 85);',
        'box-sizing: border-box;',
        'line-height: 1.4;',
        'max-height: calc(-120px + 100vh);',
        'overflow-y: auto;',
        'width: 100%;',
    ].join(' ');

    const negPanel = document.createElement('div');
    negPanel.className = 'gic-negative-prompt-panel';
    negPanel.style.cssText = [
        'background: rgba(40, 0, 0, 0.88);',
        'color: rgb(255, 204, 204);',
        'padding: 10px 12px;',
        'border-radius: 4px;',
        'font-size: 12px;',
        'font-family: monospace;',
        'white-space: pre-wrap;',
        'word-break: break-word;',
        'overflow-wrap: anywhere;',
        'border: 1px solid rgb(136, 68, 68);',
        'box-sizing: border-box;',
        'line-height: 1.4;',
        'max-height: calc(-120px + 100vh);',
        'overflow-y: auto;',
        'width: 100%;',
    ].join(' ');

    overlay.appendChild(keywordRow);
    overlay.appendChild(resolutionRow);
    overlay.appendChild(modelRow);
    overlay.appendChild(copyRow);
    overlay.appendChild(promptPanel);
    overlay.appendChild(negPanel);

    container.appendChild(overlay);
    applySplitOverlayLayout(container, overlay);
    gicOverlayLog('create-overlay', { containerClass: container.className || container.tagName }, true);
    return overlay;
}

function removePromptOverlay(panel) {
    if (!panel) return;
    panel.querySelectorAll('.' + PROMPT_OVERLAY_CLASS).forEach(el => el.remove());
}

async function copyTextWithFeedback(text, successMessage) {
    const value = String(text ?? '');
    gicOverlayLog('copy-click', { len: value.length, msg: successMessage }, true);

    if (!value) {
        showGicCopyToast('コピー対象のプロンプトが空です', true);
        return false;
    }

    let copied = false;

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(value);
            copied = true;
        } catch (_) {
            copied = false;
        }
    }

    if (!copied) {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('aria-hidden', 'true');
        ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        try {
            ta.focus({ preventScroll: true });
            ta.select();
            ta.setSelectionRange(0, ta.value.length);
            copied = Boolean(document.execCommand('copy'));
        } catch (_) {
            copied = false;
        } finally {
            ta.remove();
        }
    }

    gicOverlayLog('copy-result', { copied, len: value.length }, true);
    showGicCopyToast(
        copied ? successMessage : 'クリップボードにコピーできませんでした',
        !copied
    );
    return copied;
}

function showGicCopyToast(message, isError = false) {
    let toast = document.getElementById('gic-prompt-copy-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'gic-prompt-copy-toast';
        toast.style.cssText = [
            'position: fixed;',
            'bottom: 24px;',
            'right: 24px;',
            'z-index: 2147483647;',
            'padding: 10px 16px;',
            'border-radius: 6px;',
            'font-size: 13px;',
            'font-weight: bold;',
            'color: #ffffff;',
            'pointer-events: none;',
            'box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);',
            'transition: opacity 0.2s ease;',
            'opacity: 0;',
        ].join(' ');
        document.body.appendChild(toast);
    }

    toast.textContent = message;
    toast.style.background = isError ? 'rgba(165, 25, 25, 0.96)' : 'rgba(28, 28, 28, 0.96)';
    toast.style.border = isError ? '1px solid #ff7b7b' : '1px solid #69b869';
    toast.style.opacity = '1';

    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => {
        toast.style.opacity = '0';
    }, 2200);
}

function bindOverlayButton(btn, fn) {
    if (!btn || btn.dataset.gicBound === '1') return;
    btn.dataset.gicBound = '1';

    let lastRunAt = 0;

    const triggerOnce = (source, e) => {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        const now = Date.now();
        gicOverlayLog('btn-event', { source, className: btn.className, dt: now - lastRunAt }, true);
        if (now - lastRunAt < 300) return;
        lastRunAt = now;
        fn();
    };

    btn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        gicOverlayLog('btn-event', { source: 'pointerdown', className: btn.className }, true);
    }, true);

    btn.addEventListener('pointerup', (e) => triggerOnce('pointerup', e), true);
    btn.addEventListener('click', (e) => triggerOnce('click', e), true);
}

function findFieldByLabelOrAttr(roots, { includeRegex, excludeRegex, tagSelector = 'textarea, input, select' }) {
    const isVisible = (el) => {
        if (!el) return false;
        const cs = window.getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && el.offsetParent !== null;
    };

    const getFieldContextText = (el) => {
        const own = `${el.name || ''} ${el.id || ''} ${el.className || ''} ${el.dataset?.field || ''} ${el.dataset?.key || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`;
        const prev = el.previousElementSibling ? el.previousElementSibling.textContent || '' : '';
        const parentBlock = el.closest('label, .field, .form-group, .gic-row, .gic-field, [class*="row"], [class*="field"], [class*="item"], tr, td, div');
        let nearLabel = '';
        if (parentBlock) {
            const lbl = parentBlock.querySelector('label, .label, .title, th, [class*="label"], [class*="title"]');
            if (lbl && !lbl.contains(el)) {
                nearLabel = lbl.textContent || '';
            } else if (parentBlock.tagName === 'LABEL') {
                nearLabel = parentBlock.textContent || '';
            }
        }
        return `${own} ${prev} ${nearLabel}`.trim();
    };

    for (const root of roots) {
        if (!root) continue;
        const candidates = Array.from(root.querySelectorAll(tagSelector)).filter((el) => {
            if (el.closest('.gic-prompt-overlay')) return false;
            if (el.type === 'hidden' || el.type === 'button' || el.type === 'submit' || el.type === 'checkbox' || el.type === 'radio') return false;
            const ctx = getFieldContextText(el);
            if (excludeRegex && excludeRegex.test(ctx)) return false;
            return includeRegex.test(ctx);
        });
        const visible = candidates.find(isVisible);
        if (visible) return visible;
        if (candidates[0]) return candidates[0];
    }
    return null;
}

function applyReusePromptToModal(overlay, promptText, negPromptText, width = 0, height = 0) {
    const isVisible = (el) => {
        if (!el || !el.isConnected) return false;
        const cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0;
    };

    const writeField = (el, val) => {
        if (!el) return false;
        const strVal = String(val ?? '');
        if (el.tagName === 'SELECT') {
            const normTarget = strVal.toLowerCase().replace(/\s+/g, '').replace(/[×*]/g, 'x');
            const opt = Array.from(el.options).find((o) => {
                const v = (o.value || '').toLowerCase().replace(/\s+/g, '').replace(/[×*]/g, 'x');
                const t = (o.textContent || '').toLowerCase().replace(/\s+/g, '').replace(/[×*]/g, 'x');
                return v === normTarget || t === normTarget || t.includes(normTarget);
            });
            if (!opt) return false;
            el.value = opt.value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }
        const proto = el.tagName === 'TEXTAREA'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
            setter.call(el, strVal);
        } else {
            el.value = strVal;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
        return true;
    };

    const pickVisible = (selector) => {
        const list = Array.from(document.querySelectorAll(selector)).filter((el) => !el.closest('.gic-prompt-overlay'));
        return list.find(isVisible) || list[0] || null;
    };

    const promptField = pickVisible('textarea.lbe-img-prompt, .lbe-img-prompt');
    const negField = pickVisible('textarea.lbe-negative-prompt, .lbe-negative-prompt');
    const resField = pickVisible('select.lbe-resolution-select, .lbe-resolution-select');

    const pApplied = promptField ? writeField(promptField, promptText ?? '') : false;
    const nApplied = negField ? writeField(negField, negPromptText ?? '') : false;

    const w = Number(width || overlay?.dataset?.gicResWidth || 0);
    const h = Number(height || overlay?.dataset?.gicResHeight || 0);
    const resApplied = (w > 0 && h > 0 && resField) ? writeField(resField, `${w}x${h}`) : false;

}

function getKeywordForImage(charName, fileName) {
    if (!charName || !fileName) return null;
    try {
        const ctx = getContext();
        let char = null;
        if (ctx?.characters?.[ctx?.characterId]?.name === charName) {
            char = ctx.characters[ctx.characterId];
        }
        if (!char && ctx?.character?.name === charName) {
            char = ctx.character;
        }
        if (!char && Array.isArray(ctx?.characters)) {
            char = ctx.characters.find(c => c?.name === charName);
        }
        if (!char) return null;

        const ext = char?.data?.extensions?.image_display_extension;
        if (!ext || typeof ext !== 'object') return null;

        // 元ファイル名 + サムネイル名のバリアントを照合対象にする
        const targets = new Set([fileName]);
        const baseMatch = fileName.match(/^(.+)\.(png|jpe?g|gif|webp|avif|bmp)$/i);
        if (baseMatch) {
            targets.add(`${baseMatch[1]}_img_thum.png`);
        }
        const videoMatch = fileName.match(/^(.+)\.(mp4|webm)$/i);
        if (videoMatch) {
            targets.add(`${videoMatch[1]}_${videoMatch[2].toLowerCase()}_thum.png`);
        }

        for (const [kw, val] of Object.entries(ext)) {
            if (kw === 'default' || kw === 'thumbnail') continue;
            const arr = Array.isArray(val) ? val : [val];
            for (const p of arr) {
                if (typeof p !== 'string') continue;
                let fn = p.split('/').pop().split('?')[0].split('#')[0];
                try { fn = decodeURIComponent(fn); } catch (e) { /* ignore */ }
                if (targets.has(fn)) return kw;
            }
        }
    } catch (e) { /* ignore */ }
    return null;
}

const GIC_OVERLAY_DBG = true;
const GIC_DBG_THROTTLE_MS = 15000;
const __gicDbgLastByKey = new Map();

function gicOverlayLog(key, payload, force = false, minIntervalMs = GIC_DBG_THROTTLE_MS) {
    if (!GIC_OVERLAY_DBG) return;

    const now = Date.now();
    const prev = __gicDbgLastByKey.get(key) || { at: 0, raw: '' };
    const rawPayload = typeof payload === 'object' && payload !== null
        ? JSON.stringify(payload)
        : String(payload ?? '');

    if (!force) {
        if (now - prev.at < minIntervalMs) {
            return;
        }
    }

    __gicDbgLastByKey.set(key, { at: now, raw: rawPayload });
    //console.log('[GIC-OVERLAY-DBG]', key, payload ?? '');
}

function resolveImageIdentityForOverlay(img, hostEl) {
    let charName =
        img?.dataset?.gicOrigChar ||
        hostEl?.dataset?.gicOrigChar ||
        hostEl?.dataset?.charName ||
        getCurrentCharacterName() ||
        null;

    let fileName =
        img?.dataset?.gicOrigFile ||
        hostEl?.dataset?.gicOrigFile ||
        hostEl?.dataset?.fileName ||
        hostEl?.dataset?.file ||
        null;

    if (!fileName && img) {
        const candidates = [
            img.dataset?.gicPendingSrc,
            img.dataset?.gicOrigSrc,
            img.getAttribute('data-file'),
            img.getAttribute('data-filename'),
            img.getAttribute('src'),
            img.src,
        ].filter(Boolean);

        for (const raw of candidates) {
            if (typeof raw !== 'string') continue;
            if (raw.startsWith('data:') || raw.startsWith('blob:')) continue;
            const clean = raw.split('?')[0].split('#')[0];
            const lastSeg = clean.split('/').pop();
            if (!lastSeg) continue;
            let decoded = lastSeg;
            try { decoded = decodeURIComponent(lastSeg); } catch (e) { /* ignore */ }
            const resolved = resolveOriginalFileName(decoded) || decoded;
            if (/\.(png|jpe?g|gif|webp|avif|bmp|mp4|webm)$/i.test(resolved)) {
                fileName = resolved;
                break;
            }
        }
    }

    gicOverlayLog('resolveImageIdentityForOverlay:', {
        charName,
        fileName,
        imgSrc: img?.currentSrc || img?.src || null,
        imgClasses: img?.className || null,
        hostClasses: hostEl?.className || null,
    });

    return { charName, fileName };
}

function resolveImageModelForDisplay(charName, fileName, origFileName) {
    const candidates = [fileName, origFileName].filter(Boolean);
    for (const name of candidates) {
        const saved = getImageModel(charName, name);
        const normalizedSaved = normalizeModelDisplayName(saved);
        if (normalizedSaved) return normalizedSaved;
    }
    return '未登録';
}

function updatePromptOverlay(panel) {
    if (!panel) {
        gicOverlayLog('updatePromptOverlay aborted: panel is null/undefined');
        return;
    }

    // ★ 100ms以内の再呼び出しを抑制（MutationObserver連鎖によるチラつき防止）
    if (panel.dataset.gicUpdating === '1') return;
    panel.dataset.gicUpdating = '1';
    setTimeout(() => { delete panel.dataset.gicUpdating; }, 100);

    const img = panel.tagName === 'IMG' ? panel : panel.querySelector('img');
    if (!img) {
        gicOverlayLog('updatePromptOverlay: no <img> inside panel, removing overlay', panel);
        removePromptOverlay(panel);
        return;
    }

    const { charName, fileName } = resolveImageIdentityForOverlay(img, panel);
    if (!charName || !fileName) {
        gicOverlayLog('updatePromptOverlay: missing charName or fileName', { charName, fileName, img });
        removePromptOverlay(panel);
        return;
    }

    if (!img.dataset.gicOrigChar) img.dataset.gicOrigChar = charName;
    if (!img.dataset.gicOrigFile) img.dataset.gicOrigFile = fileName;
    const origFileName = img.dataset.gicOrigFile || fileName;

    const prompt = getImagePrompt(charName, fileName) || '';
    const negativePrompt = getImageNegativePrompt(charName, fileName) || '';
    const modelValue = resolveImageModelForDisplay(charName, fileName, origFileName);

    // ★ 既存オーバーレイの内容が変わっていない場合は以降の処理をスキップ
    //   MutationObserver → syncModalPreviews → updatePromptOverlay のループを断つ
    const existingOverlay =
        (panel.tagName === 'IMG' ? panel.parentElement : panel)?.querySelector('.' + PROMPT_OVERLAY_CLASS);
    if (existingOverlay) {
        const samePrompt = (existingOverlay.dataset.gicPrompt || '') === prompt;
        const sameNeg    = (existingOverlay.dataset.gicNegPrompt || '') === negativePrompt;
        const sameModel  = (existingOverlay.dataset.gicModel || '') === modelValue;
        if (samePrompt && sameNeg && sameModel) {
            gicOverlayLog('updatePromptOverlay: content unchanged, skip redraw');
            return;
        }
    }
        
    gicOverlayLog('prompt lookup result:', {
        charName,
        fileName,
        hasPrompt: Boolean(prompt),
        hasNegPrompt: Boolean(negativePrompt),
        promptLen: prompt.length,
        negLen: negativePrompt.length,
    });

    if (!prompt && !negativePrompt) {
        gicOverlayLog('updatePromptOverlay: both prompt and negativePrompt empty -> removePromptOverlay');
        removePromptOverlay(panel);
        return;
    }

    const targetContainer = (panel.tagName === 'IMG' && panel.parentElement)
        ? panel.parentElement
        : panel;
    const cs = window.getComputedStyle(targetContainer);
    if (cs.position === 'static') {
        targetContainer.style.position = 'relative';
    }

    let overlay = targetContainer.querySelector('.' + PROMPT_OVERLAY_CLASS);
    const createdNew = !overlay;
    if (!overlay) {
        overlay = createPromptOverlay(targetContainer);
    }

    // overlay 生成・取得直後、各子要素の描画更新前
    overlay.dataset.gicPrompt = prompt;
    overlay.dataset.gicNegPrompt = negativePrompt;
    overlay.dataset.gicModel = modelValue;

    applySplitOverlayLayout(targetContainer, overlay);

    // 親コンテナホバー時に確実に表示されるよう JS 側でもホバー状態を補助同期
    if (!targetContainer.dataset.gicHoverBound) {
        targetContainer.dataset.gicHoverBound = '1';

        const ensureVisible = () => {
            const ov = targetContainer.querySelector('.' + PROMPT_OVERLAY_CLASS);
            if (!ov) return;
            if (ov.style.opacity !== '1') ov.style.opacity = '1';
            if (ov.style.pointerEvents !== 'auto') ov.style.pointerEvents = 'auto';
        };

        const clearInlineState = (e) => {
            const ov = targetContainer.querySelector('.' + PROMPT_OVERLAY_CLASS);
            if (!ov) return;
            const related = e?.relatedTarget;
            if (related && (ov.contains(related) || targetContainer.contains(related))) {
                return;
            }
            if (ov.style.opacity !== '') ov.style.opacity = '';
            if (ov.style.pointerEvents !== '') ov.style.pointerEvents = '';
        };

        targetContainer.addEventListener('pointerenter', ensureVisible);
        targetContainer.addEventListener('pointerleave', clearInlineState);
    }

    const keyword = getKeywordForImage(charName, fileName);
    const keywordRow = overlay.querySelector('.gic-keyword-row');
    const keywordBtn = overlay.querySelector('.gic-keyword-label-btn');
    const keywordText = overlay.querySelector('.gic-keyword-text');
    if (keywordRow) {
        keywordRow.style.display = keyword ? 'flex' : 'none';
        if (keywordText && keywordText.textContent !== (keyword || '')) {
            keywordText.textContent = keyword || '';
        }
    } else if (keyword) {
        if (keywordBtn) keywordBtn.style.display = '';
        if (keywordText) {
            keywordText.style.display = '';
            if (keywordText.textContent !== keyword) keywordText.textContent = keyword;
        }
    } else {
        if (keywordBtn) keywordBtn.style.display = 'none';
        if (keywordText) keywordText.style.display = 'none';
    }

    const resolutionRow = overlay.querySelector('.gic-resolution-row');
    const resolutionText = overlay.querySelector('.gic-resolution-text');
    const mediaEl = targetContainer.querySelector('img, video, canvas, .stj-media-zoom-content') || img;

    const syncResolution = () => {
        if (!resolutionRow || !resolutionText) return;
        let w = 0;
        let h = 0;
        if (mediaEl) {
            w = mediaEl.naturalWidth || mediaEl.videoWidth || mediaEl.width || 0;
            h = mediaEl.naturalHeight || mediaEl.videoHeight || mediaEl.height || 0;
        }
        if (w > 0 && h > 0) {
            overlay.dataset.gicResWidth = String(w);
            overlay.dataset.gicResHeight = String(h);
            const formatted = `${w} × ${h}`;
            if (resolutionText.textContent !== formatted) {
                resolutionText.textContent = formatted;
            }
            resolutionRow.style.display = 'flex';
        } else {
            if (resolutionText.textContent !== '取得中...') {
                resolutionText.textContent = '取得中...';
            }
            resolutionRow.style.display = mediaEl ? 'flex' : 'none';
        }
    };

    syncResolution();
    if (mediaEl && !mediaEl.dataset.gicResBound) {
        mediaEl.dataset.gicResBound = '1';
        mediaEl.addEventListener('load', syncResolution);
        mediaEl.addEventListener('loadedmetadata', syncResolution);
    }

    const modelRow = overlay.querySelector('.gic-model-row');
    const modelText = overlay.querySelector('.gic-model-text');
    if (modelRow && modelText) {
        if (modelText.textContent !== modelValue) {
            modelText.textContent = modelValue;
        }
        modelRow.style.display = 'flex';
    }
    
    const modelLabel = document.createElement('span');
    modelLabel.className = 'gic-overlay-meta-label';
    modelLabel.textContent = 'Model';
    modelLabel.style.cssText = 'opacity:0.75;min-width:56px;flex-shrink:0;';
    
    const modelEl = overlay.querySelector('.gic-overlay-model-value');
    if (modelEl) {
        modelEl.textContent = resolveImageModelForDisplay(charName, currentFileName, originalFileName);
    }
    
    const copyBtn = overlay.querySelector('.gic-prompt-copy');
    if (copyBtn) copyBtn.style.display = prompt ? '' : 'none';

    const copyNegBtn = overlay.querySelector('.gic-negative-prompt-copy');
    if (copyNegBtn) copyNegBtn.style.display = negativePrompt ? '' : 'none';

    const copyBothBtn = overlay.querySelector('.gic-both-prompt-copy');
    if (copyBothBtn) copyBothBtn.style.display = (prompt || negativePrompt) ? '' : 'none';

    const promptPanel = overlay.querySelector('.gic-prompt-panel');
    if (promptPanel) {
        if (prompt) {
            promptPanel.style.display = '';
            if (promptPanel.textContent !== prompt) promptPanel.textContent = prompt;
        } else {
            promptPanel.style.display = 'none';
        }
    }

    const negPanel = overlay.querySelector('.gic-negative-prompt-panel');
    if (negPanel) {
        if (negativePrompt) {
            negPanel.style.display = '';
            if (negPanel.textContent !== negativePrompt) negPanel.textContent = negativePrompt;
        } else {
            negPanel.style.display = 'none';
        }
    }

    gicOverlayLog('updatePromptOverlay completed:', {
        createdNew,
        containerTag: targetContainer.tagName,
        containerClass: targetContainer.className,
        keyword: keyword || null,
    });
}

function closePreviewElement(el) {
    if (!el || !el.parentNode) return;
    const closeBtn = el.querySelector('.dragClose');
    if (closeBtn && typeof closeBtn.click === 'function') {
        try { closeBtn.click(); return; } catch (e) { /* fallback */ }
    }
    try { el.remove(); } catch (e) { /* ignore */ }
}

function closeAllPreviews() {
    const previews = getAllPreviews();
    window.__gicPendingPreview = null;
    if (previews.length === 0) {
        currentPreviewEl = null;
        return;
    }
    for (const el of previews) closePreviewElement(el);
    currentPreviewEl = null;
    console.log(`[GIC] ギャラリーが閉じたため ${previews.length} 個のプレビューを閉じました`);
}

function styleGalleryWindowCloseButton() {
    const galleryEls = document.querySelectorAll('#gallery');
    galleryEls.forEach(galleryEl => {
        const closeButtons = galleryEl.querySelectorAll('.dragClose');
        closeButtons.forEach(btn => {
            if (btn.closest('.galleryImageDraggable')) return;
            btn.style.setProperty('display', 'none', 'important');
            btn.style.setProperty('visibility', 'hidden', 'important');
            btn.style.setProperty('pointer-events', 'none', 'important');
            btn.style.setProperty('opacity', '0', 'important');
        });
    });
}

function hideGalleryUploadMessage() {
    const messages = [
        'Drag and drop images onto the gallery',
        'Images can also be found in the folder',
    ];

    document.querySelectorAll('.nGY2GalleryTop, .nGY2GalleryHeader').forEach(el => {
        el.style.setProperty('display', 'none', 'important');
    });

    const roots = [];
    const toastContainer = document.getElementById('toast-container');
    if (toastContainer) roots.push(toastContainer);
    const galleryEl = document.getElementById('gallery');
    if (galleryEl) roots.push(galleryEl);

    for (const root of roots) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        const toHide = new Set();
        let node;
        while ((node = walker.nextNode())) {
            const t = node.textContent || '';
            let matched = false;
            for (const msg of messages) {
                if (t.includes(msg)) { matched = true; break; }
            }
            if (!matched) continue;

            let el = node.parentElement;
            let candidate = null;
            while (el && el !== document.body) {
                const text = el.textContent || '';
                if (text.length > 300) break;
                candidate = el;
                el = el.parentElement;
            }
            if (candidate) toHide.add(candidate);
        }

        toHide.forEach(el => {
            if (getComputedStyle(el).display !== 'none') {
                el.style.setProperty('display', 'none', 'important');
            }
        });
    }
}

function applyGalleryWindowLayout() {
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (vw !== _lastWindowWidthForGallery) {
        _lastWindowWidthForGallery = vw;
        for (const sel of GALLERY_WINDOW_SELECTORS) {
            document.querySelectorAll(sel).forEach(el => {
                if (galleryBaseWidthCache.has(el)) {
                    galleryBaseWidthCache.delete(el);
                }
            });
        }
    }

    for (const sel of GALLERY_WINDOW_SELECTORS) {
        const elements = document.querySelectorAll(sel);
        for (const el of elements) {
            el.setAttribute('draggable', 'false');
            el.querySelectorAll('*').forEach(child => {
                if (!child.hasAttribute('draggable') || child.getAttribute('draggable') === 'true') {
                    child.setAttribute('draggable', 'false');
                }
            });

            el.style.setProperty('position', 'fixed', 'important');
            el.style.setProperty('top', '0', 'important');
            el.style.setProperty('bottom', '0', 'important');
            el.style.setProperty('left', '0', 'important');
            el.style.setProperty('right', 'auto', 'important');
            el.style.setProperty('transform', 'none', 'important');
            el.style.setProperty('margin', '0', 'important');

            el.style.setProperty('height', vh + 'px', 'important');
            el.style.setProperty('min-height', vh + 'px', 'important');
            el.style.setProperty('max-height', vh + 'px', 'important');

            if (el.dataset.gicHeightLogged !== 'true') {
                el.dataset.gicHeightLogged = 'true';
                console.log(`[GIC] ギャラリー高さ: viewport=${vh}px（上下いっぱい）`);
            }

            if (!galleryBaseWidthCache.has(el)) {
                el.style.removeProperty('width');
                el.style.removeProperty('max-width');
                const w = el.getBoundingClientRect().width;
                if (w > 0) {
                    galleryBaseWidthCache.set(el, w);
                    console.log(`[GIC] ギャラリー幅: ST本来=${Math.round(w)}px`);
                }
            }

            if (galleryBaseWidthCache.has(el)) {
                const baseW = galleryBaseWidthCache.get(el);
                const S = window.S || ((px) => px);
                const maxW = Math.max(S(100), vw - S(GALLERY_WINDOW_MAX_VIEWPORT_MARGIN));
                // ★ 4K 環境で baseW が 2倍（960等）に誤測定されるケースへの防御
                //   ST 本来の gallery 幅は 480px なので、それを超える場合はキャップ
                const BASE_GALLERY_W = 480;
                const effectiveBaseW = Math.min(baseW, BASE_GALLERY_W);
                if (baseW > BASE_GALLERY_W) {
                    console.log(
                        `[GIC] 🩹 baseW をキャップ: ${Math.round(baseW)}px → ${BASE_GALLERY_W}px ` +
                        `(二重スケーリング防止)`
                    );
                }
                const targetW = Math.min(maxW, Math.round(S(effectiveBaseW + GALLERY_WINDOW_WIDTH_EXTRA)));
                el.style.setProperty('width', targetW + 'px', 'important');
                el.style.setProperty('max-width', targetW + 'px', 'important');
                el.style.setProperty('margin', '0', 'important');
                el.style.setProperty('transform', 'none', 'important');
            }
        }
    }
}

function resetGalleryHeightCache() {
    for (const sel of GALLERY_WINDOW_SELECTORS) {
        const elements = document.querySelectorAll(sel);
        for (const el of elements) {
            if (galleryBaseHeightCache.has(el)) {
                galleryBaseHeightCache.delete(el);
                console.log('[GIC] ギャラリー高さキャッシュをリセット');
            }
            if (galleryBaseWidthCache.has(el)) {
                galleryBaseWidthCache.delete(el);
            }
            el.style.removeProperty('width');
            el.style.removeProperty('max-width');

            if (el.dataset.gicHeightLogged) delete el.dataset.gicHeightLogged;
        }
    }
    _paginationSnapshot = { count: -1, since: 0, stable: false };
    _paginationWindowStart = 0;
    _paginationWindowManual = false;
    _galleryTotalPagesCache = 0;
    _lastPagerSignature = '';

    const pager = document.querySelector('.gic-pagination-pager');
    if (pager) pager.remove();

    _bulkDeleteMode = false;
    pruneStaleBulkSelections();
    _bulkDeleteSelected.clear();
    document.body.classList.remove('gic-bulk-delete-mode');
    document.querySelectorAll('.gic-bulk-selected').forEach(el => el.classList.remove('gic-bulk-selected'));
    removeBulkOverlays();
    const bulkBtn = document.getElementById('gic-bulk-delete-button');
    if (bulkBtn) bulkBtn.remove();
    const floatingBtn = document.getElementById('gic-floating-bulk-exit');
    if (floatingBtn) floatingBtn.remove();

    const folderInput = document.querySelector('.gallery-folder-input.gic-bulk-shortened-input');
    if (folderInput) folderInput.classList.remove('gic-bulk-shortened-input');

    const galleryEl = document.getElementById('gallery');
    if (galleryEl) galleryEl.style.removeProperty('--gic-bulk-banner-text');
    currentPreviewEl = null;
}

function positionPager(pager) {
    if (!pager) return;
    const galleryEl = document.getElementById('gallery');
    if (!galleryEl) return;
    const gr = galleryEl.getBoundingClientRect();
    if (gr.width === 0 || gr.height === 0) return;

    const S = window.S || ((px) => px);
    const rightInset = (window.innerWidth - gr.right) + S(PAGINATION_OFFSET_LEFT);
    const bottom     = (window.innerHeight - gr.bottom) + S(PAGINATION_OFFSET_UP);

    pager.style.setProperty('position', 'fixed', 'important');
    pager.style.setProperty('right', Math.round(rightInset) + 'px', 'important');
    pager.style.setProperty('left', 'auto', 'important');
    pager.style.setProperty('bottom', Math.round(bottom) + 'px', 'important');
    pager.style.setProperty('top', 'auto', 'important');
    pager.style.setProperty('z-index', '2147483647', 'important');
}

function getGalleryTotalPages() {
    const galleryEl = document.getElementById('gallery');
    if (!galleryEl) return 0;

    const nGY2El = galleryEl.querySelector('.nGY2Gallery');
    if (nGY2El) {
        const attrs = [
            'data-nanogallery2-pagination-totalpages',
            'data-nanogallery2-totalpages',
            'data-pagination-total',
        ];
        for (const attr of attrs) {
            const v = nGY2El.getAttribute(attr);
            if (v) {
                const n = parseInt(v, 10);
                if (n > 0) return n;
            }
        }
    }

    if (_galleryTotalPagesCache > 0) {
        const dots = document.querySelectorAll('.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage');
        if (dots.length > _galleryTotalPagesCache) _galleryTotalPagesCache = dots.length;
        return _galleryTotalPagesCache;
    }

    return document.querySelectorAll('.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage').length;
}

function goToPageIndex(targetIdx, dots) {
    // ★ dots 引数は使わず、クリック時点の DOM から最新の dots を取り直す
    const container = document.querySelector('.nGY2GalleryBottom');
    const liveDots = container
        ? Array.from(container.querySelectorAll(
            '.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage'
          ))
        : dots;

    const dot = liveDots[targetIdx];
    if (!dot) {
        console.warn(`[GIC] ページ${targetIdx + 1} の dot が見つかりません`);
        return false;
    }

    try {
        const rect = dot.getBoundingClientRect();
        const x = rect.width > 0 ? Math.round(rect.left + rect.width / 2) : 0;
        const y = rect.height > 0 ? Math.round(rect.top + rect.height / 2) : 0;
        const base = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: 0,
        };

        // mousedown → mouseup → click の完全シーケンス
        // （nGY2 が mousedown/mouseup を拾う実装でも反応するよう保険をかける）
        dot.dispatchEvent(new MouseEvent('mousedown', base));
        dot.dispatchEvent(new MouseEvent('mouseup', base));
        dot.click();

        console.log(`[GIC] ページ${targetIdx + 1} に移動イベントを送信`);
        return true;
    } catch (e) {
        console.warn('[GIC] goToPageIndex dispatch error:', e);
        return false;
    }
}

function applyPageNumbers() {
    const container = document.querySelector('.nGY2GalleryBottom');
    if (!container) return;

    if (container.dataset.gicSelectGuardInstalled !== 'true') {
        container.dataset.gicSelectGuardInstalled = 'true';
        container.addEventListener('mousedown', (e) => {
            if (e.target === container) e.preventDefault();
        }, true);
    }

    const dots = Array.from(container.querySelectorAll('.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage'));
    if (dots.length === 0) {
        const pager = document.querySelector('.gic-pagination-pager');
        if (pager) pager.remove();
        _lastPagerSignature = '';
        return;
    }

    const now = performance.now();
    const domDotsCount = dots.length;
    const totalPages = getGalleryTotalPages();
    const effectiveCount = Math.max(domDotsCount, totalPages);

    if (effectiveCount !== _paginationSnapshot.count) {
        _paginationSnapshot = { count: effectiveCount, since: now, stable: false };
    } else if (!_paginationSnapshot.stable &&
               now - _paginationSnapshot.since >= PAGINATION_STABLE_DELAY_MS) {
        _paginationSnapshot.stable = true;
    }

    if (!_paginationSnapshot.stable) return;

    const currentIdx = dots.findIndex(dot => dot.classList.contains('nGY2paginationRectangleCurrentPage'));
    const currentPage = currentIdx >= 0 ? currentIdx : 0;
    const pageSize = PAGINATION_PAGE_SIZE;
    const totalCount = effectiveCount;
    const isSmall = totalCount <= PAGINATION_MAX_VISIBLE;

    let windowStart, windowEnd;
    if (isSmall) {
        windowStart = 0; windowEnd = totalCount;
        _paginationWindowStart = 0;
    } else {
        windowStart = _paginationWindowStart;
        if (!_paginationWindowManual) {
            if (currentPage < windowStart || currentPage >= windowStart + pageSize) {
                windowStart = Math.floor(currentPage / pageSize) * pageSize;
            }
        }
        if (windowStart < 0) windowStart = 0;
        if (windowStart > totalCount - pageSize) windowStart = Math.max(0, totalCount - pageSize);
        _paginationWindowStart = windowStart;
        windowEnd = Math.min(windowStart + pageSize, totalCount);
    }

    const signature = `${totalCount}|${windowStart}|${windowEnd}|${currentPage}|${isSmall ? 1 : 0}`;
    let pager = document.querySelector('.gic-pagination-pager');
    if (signature === _lastPagerSignature && pager) {
        positionPager(pager);
        return;
    }
    _lastPagerSignature = signature;

    dots.forEach((dot) => {
        const existing = dot.querySelector('.gic-page-number');
        if (existing) existing.remove();
        dot.classList.add('gic-hidden-by-pager');
        dot.dataset.gicHiddenByPager = 'true';
    });

    if (pager) pager.remove();

    pager = document.createElement('div');
    pager.className = 'gic-pagination-pager';

    const canPrev = !isSmall && windowStart > 0;
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'gic-pagination-nav';
    prev.textContent = '<';
    if (!canPrev) {
        prev.classList.add('gic-pagination-disabled');
        prev.disabled = true;
        prev.title = '前のページ群（現在先頭）';
    } else {
        prev.title = '前のページ群（表示範囲を戻す）';
        prev.addEventListener('click', (e) => {
            e.preventDefault(); e.stopPropagation();
            // ★ スタックしていれば先に解除
            if (isPageSwitchStale()) forceResetPageSwitch('before pager nav prev');
            _paginationWindowStart = Math.max(0, windowStart - pageSize);
            _paginationWindowManual = true;
            _lastPagerSignature = '';
            applyPageNumbers();
        });
    }
    pager.appendChild(prev);

    for (let i = windowStart; i < windowEnd; i++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gic-pagination-page';
        if (i === currentPage) btn.classList.add('gic-pagination-current');
        btn.textContent = String(i + 1);
        btn.title = `ページ ${i + 1}`;
        btn.addEventListener('click', (e) => {
            e.preventDefault(); e.stopPropagation();

            // ★ スタックしていれば先に解除
            if (isPageSwitchStale()) {
                forceResetPageSwitch('before pager click');
            }

            if (!isSmall) _paginationWindowStart = Math.floor(i / pageSize) * pageSize;
            _paginationWindowManual = false;
            _lastPagerSignature = '';

            // ★ 明示的にページ切替を起動
            //   （document capture 側のハンドラと二重に呼ばれるが、
            //     _pageSwitchInProgress ガードにより実処理は一度だけ）
            handlePageSwitchAsync().catch(err => console.warn('[GIC] page switch error:', err));

            goToPageIndex(i, dots);
            setTimeout(() => applyPageNumbers(), 200);
        });
        pager.appendChild(btn);
    }

    const canNext = !isSmall && windowEnd < totalCount;
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'gic-pagination-nav';
    next.textContent = '>';
    if (!canNext) {
        next.classList.add('gic-pagination-disabled');
        next.disabled = true;
        next.title = '次のページ群（現在末尾）';
    } else {
        next.title = '次のページ群（表示範囲を進める）';
        next.addEventListener('click', (e) => {
            e.preventDefault(); e.stopPropagation();
            // ★ スタックしていれば先に解除
            if (isPageSwitchStale()) forceResetPageSwitch('before pager nav next');
            _paginationWindowStart = Math.min(Math.max(0, totalCount - pageSize), windowStart + pageSize);
            _paginationWindowManual = true;
            _lastPagerSignature = '';
            applyPageNumbers();
        });
    }
    pager.appendChild(next);

    document.body.appendChild(pager);
    positionPager(pager);
}

// ============================================================
// ★ 画像プレビュー: サムネイル(_img_thum.png) → 元画像 変換
//    ★ メモリキャッシュ済み元画像を優先使用（1秒遅延を解消）
// ============================================================
function fitPreviewToViewport(panel) {
    if (!panel) return;

    try {
        const charName = getCurrentCharacterName();
        panel.querySelectorAll('img').forEach(img => {
            // 既に元画像へ差し替え済みならスキップ（二重処理防止）
            if (img.dataset?.gicPreviewOriginal === '1') return;

            const srcAttr = img.getAttribute('src') || '';
            const src = srcAttr || img.src || '';
            if (!src) return;

            // サムネイル名を決定
            //   ① src がインターセプタで blob に差し替えられている場合:
            //      data-gic-pending-src に元の _img_thum.png URL が残っている
            //   ② 旧経路（src が直接 _img_thum.png の URL）:
            //      src から直接取り出す
            let thumbFileName = null;

            const pendingSrc = img.dataset?.gicPendingSrc || '';
            if (pendingSrc && pendingSrc.includes('_img_thum.png')) {
                const cleanPending = pendingSrc.split('?')[0].split('#')[0];
                const lastSegRaw = cleanPending.split('/').pop() || '';
                try { thumbFileName = decodeURIComponent(lastSegRaw); }
                catch (e) { thumbFileName = lastSegRaw; }
            } else if (!src.startsWith('blob:') && !src.startsWith('data:')) {
                const cleanSrc = src.split('?')[0].split('#')[0];
                const lastSegRaw = cleanSrc.split('/').pop() || '';
                try { thumbFileName = decodeURIComponent(lastSegRaw); }
                catch (e) { thumbFileName = lastSegRaw; }
            }

            if (!thumbFileName || !thumbFileName.endsWith(IMG_THUMB_SUFFIX)) return;

            const origFile = resolveOriginalFileName(thumbFileName);
            if (!origFile) return;
            if (!charName) return;

            // 元画像 URL を決定（メモリキャッシュ優先、無ければ元画像 URL）
            const cacheKey = `${charName}:${origFile}`;
            const cachedBlobUrl = _imgBlobUrlCache.get(cacheKey);

            // キャッシュにも実在一覧にも無い元画像は読み込まない（404防止）
            const knownFiles = _gicKnownFilesByChar.get(charName);
            if (!cachedBlobUrl && knownFiles && !knownFiles.has(origFile)) return;

            const origSrc = cachedBlobUrl
                ? cachedBlobUrl
                : '/user/images/' + encodeURIComponent(charName) + '/' + encodeURIComponent(origFile);

            // ★ プロンプト表示用に元ファイル名を保持
            img.dataset.gicOrigChar = charName;
            img.dataset.gicOrigFile = origFile;            
            
            console.log(
                `[GIC] 🔍 プレビュー差し替え: ${thumbFileName} → ${origFile}` +
                (cachedBlobUrl ? ' (cache)' : '')
            );

            // 二重差し替え防止フラグを立てる
            img.dataset.gicPreviewOriginal = '1';
            img.dataset.gicFitBound = '';

            // 1280pxプレビューを即表示候補にする。フル解像度PNGは使わない。
            const previewKey = `${charName}:${origFile}:preview1280`;
            const cachedPreview = _previewUrlCache.get(previewKey);

            const applyPreview = (url) => {
                if (!panel.isConnected || !url) return;
                delete panel.dataset.gicPreviewPending;
                img.src = url;
                if (typeof img.decode === 'function') {
                    img.decode().catch(() => {});
                }
                requestAnimationFrame(() => fitPreviewToViewport(panel));
            };

            if (cachedPreview) {
                applyPreview(cachedPreview);
            } else {
                // 260pxの黒枠付き正方形サムネイルは見せない。
                // プレビュー完成まで最大450msだけ非表示で待ち、間に合わなければサムネイルで表示する。
                panel.dataset.gicPreviewPending = '1';
                panel.style.setProperty('visibility', 'hidden', 'important');
                const release = () => {
                    if (panel.dataset.gicPreviewPending !== '1') return;
                    delete panel.dataset.gicPreviewPending;
                    if (panel.isConnected) fitPreviewToViewport(panel);
                };
                const holdTimer = setTimeout(release, 450);
                ensurePreviewUrl(origFile, charName).then((url) => {
                    clearTimeout(holdTimer);
                    if (url) applyPreview(url);
                    else release();
                }).catch(() => { clearTimeout(holdTimer); release(); });
            }
        });
    } catch (e) {
        console.warn('[GIC] fitPreviewToViewport img差し替えエラー:', e);
    }

    // プレビュー生成待ち中は、サムネイルのサイズでレイアウトしない
    if (panel.dataset.gicPreviewPending === '1') return;

    if (window.__gicPendingPreview) {
        fitVideoPreview(panel, window.__gicPendingPreview);
        return;
    }

    panel.querySelectorAll('video').forEach(v => {
        try { v.pause(); } catch (e) { /* ignore */ }
        try { v.remove(); } catch (e) { /* ignore */ }
    });

    const img = panel.querySelector(':scope > img') || panel.querySelector('img');
    const header = panel.querySelector('.panelControlBar');
    const closeBtn = panel.querySelector('.dragClose');
    if (!img) return;

    if (header) {
        header.style.removeProperty('height');
        header.style.removeProperty('min-height');
        header.style.removeProperty('max-height');
        header.style.removeProperty('padding');
        header.style.removeProperty('margin');
        header.style.removeProperty('overflow');
        header.style.removeProperty('background');
        header.style.removeProperty('border');
        header.style.setProperty('flex', '0 0 auto', 'important');
        header.querySelectorAll('*').forEach(child => {
            child.style.removeProperty('display');
        });
    }

    if (closeBtn) {
        const btnH = closeBtn.offsetHeight || 30;
        closeBtn.style.setProperty('position', 'fixed', 'important');
        closeBtn.style.setProperty('left', '0', 'important');
        closeBtn.style.setProperty('top', `calc(50% - ${Math.round(btnH / 2)}px)`, 'important');
        closeBtn.style.setProperty('transform', `scale(calc(${GALLERY_PREVIEW_CLOSE_SCALE} * var(--exp-scale, 1)))`, 'important');
        closeBtn.style.setProperty('transform-origin', 'left center', 'important');
        closeBtn.style.setProperty('margin', '0', 'important');
        closeBtn.style.setProperty('z-index', '15001', 'important');
    }

    img.style.setProperty('display', 'block', 'important');

    const applySize = () => {
        const nw = img.naturalWidth || 0;
        const nh = img.naturalHeight || 0;
        if (!nw || !nh) return;

        const galleryEl = document.getElementById('gallery');
        let galleryRight = 0;
        if (galleryEl) {
            const gr = galleryEl.getBoundingClientRect();
            galleryRight = Math.round(gr.right);
        }

        const vw = window.innerWidth;
        const vh = window.innerHeight;

        const availableW = Math.max(100, vw - galleryRight - GALLERY_PREVIEW_MARGIN_X);
        const availableH = Math.max(100, vh - GALLERY_PREVIEW_MARGIN_Y * 2);

        const fitScale = Math.min(availableW / nw, availableH / nh);
        const desiredScale = fitScale * GALLERY_PREVIEW_SCALE_MULTIPLIER;
        // ★ 4K/高解像度対応: 最大幅を --exp-scale でスケール
        //   1920×962 では 1440px、4K では 2880px
        const S_preview = window.S || ((px) => px);
        const maxScaleByWidth = S_preview(GALLERY_PREVIEW_MAX_WIDTH) / nw;
        const finalScale = Math.min(desiredScale, maxScaleByWidth);

        const finalW = Math.max(1, Math.floor(nw * finalScale));
        const finalH = Math.max(1, Math.floor(nh * finalScale));

        panel.style.setProperty('position', 'fixed', 'important');
        panel.style.setProperty('left', galleryRight + 'px', 'important');
        panel.style.setProperty('top', '50%', 'important');
        panel.style.setProperty('right', 'auto', 'important');
        panel.style.setProperty('bottom', 'auto', 'important');
        panel.style.setProperty('transform', 'translateY(-50%)', 'important');
        panel.style.setProperty('transform-origin', 'left center', 'important');
        panel.style.setProperty('margin', '0', 'important');
        panel.style.setProperty('padding', '0', 'important');
        panel.style.setProperty('box-sizing', 'border-box', 'important');
        panel.style.setProperty('overflow', 'visible', 'important');
        panel.style.setProperty('display', 'flex', 'important');
        panel.style.setProperty('flex-direction', 'column', 'important');
        panel.style.setProperty('width', finalW + 'px', 'important');
        panel.style.setProperty('height', 'auto', 'important');
        panel.style.setProperty('max-width', 'none', 'important');
        panel.style.setProperty('max-height', 'none', 'important');
        panel.style.setProperty('visibility', 'visible', 'important');
        panel.style.setProperty('z-index', '15000', 'important');

        img.style.setProperty('width', finalW + 'px', 'important');
        img.style.setProperty('height', finalH + 'px', 'important');
        img.style.setProperty('max-width', 'none', 'important');
        img.style.setProperty('max-height', 'none', 'important');
        img.style.setProperty('object-fit', 'contain', 'important');
        img.style.setProperty('display', 'block', 'important');
        img.style.setProperty('flex', '0 0 auto', 'important');

        if (closeBtn) {
            const btnH = closeBtn.offsetHeight || 30;
            closeBtn.style.setProperty('position', 'fixed', 'important');
            closeBtn.style.setProperty('left', '0', 'important');
            closeBtn.style.setProperty('top', `calc(50% - ${Math.round(btnH / 2)}px)`, 'important');
            
            closeBtn.style.setProperty('transform-origin', 'left center', 'important');
            closeBtn.style.setProperty('margin', '0', 'important');
            closeBtn.style.setProperty('z-index', '15001', 'important');
        }

        if (window.__gicPreviewT0 && panel.dataset.gicTimed !== '1') {
            panel.dataset.gicTimed = '1';
            console.log(`[GIC] ⏱ 拡大ビュー表示まで ${Math.round(performance.now() - window.__gicPreviewT0)}ms`);
        }
    };

    if (img.complete && img.naturalWidth) {
        applySize();
    } else {
        if (img.dataset.gicFitBound !== 'true') {
            img.dataset.gicFitBound = 'true';
            img.addEventListener('load', () => {
                if (document.body.contains(panel)) fitPreviewToViewport(panel);
            });
        }
    }
}

function fitVideoPreview(panel, pending) {
    if (!panel || !pending || !pending.title || !pending.charName) return;

    const expectedSrc = '/user/images/' + encodeURIComponent(pending.charName) + '/' + encodeURIComponent(pending.title);

    panel.querySelectorAll('img').forEach(img => {
        img.style.setProperty('display', 'none', 'important');
    });

    panel.querySelectorAll('video').forEach(v => {
        if (!v.classList.contains('gic-gallery-preview-video')) {
            try { v.pause(); } catch (e) { /* ignore */ }
            try { v.remove(); } catch (e) { /* ignore */ }
        }
    });

    document.querySelectorAll('video.gic-gallery-preview-video').forEach(v => {
        if (!panel.contains(v)) {
            try { v.pause(); } catch (e) { /* ignore */ }
            try { v.remove(); } catch (e) { /* ignore */ }
        }
    });

    panel.querySelectorAll('video.gic-gallery-preview-video').forEach(v => {
        if (v.dataset.gicSrc !== expectedSrc) {
            try { v.pause(); } catch (e) { /* ignore */ }
            try { v.remove(); } catch (e) { /* ignore */ }
        }
    });

    let video = null;
    panel.querySelectorAll('video.gic-gallery-preview-video').forEach(v => {
        if (v.dataset.gicSrc === expectedSrc) video = v;
    });

    if (!video) {
        video = document.createElement('video');
        video.className = 'gic-gallery-preview-video';
        video.dataset.gicSrc = expectedSrc;
        video.src = expectedSrc;
        video.controls = true;
        video.autoplay = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.muted = false;
        panel.appendChild(video);

        video.play().catch(() => {
            video.muted = true;
            video.play().catch(() => {});
        });

        video.addEventListener('loadedmetadata', () => {
            if (document.body.contains(panel) && document.body.contains(video)) {
                fitVideoPreview(panel, pending);
            }
        }, { once: true });
    }

    const nw = video.videoWidth || 0;
    const nh = video.videoHeight || 0;
    if (!nw || !nh) return;

    const galleryEl = document.getElementById('gallery');
    let galleryRight = 0;
    if (galleryEl) {
        const gr = galleryEl.getBoundingClientRect();
        galleryRight = Math.round(gr.right);
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const availableW = Math.max(100, vw - galleryRight - GALLERY_PREVIEW_MARGIN_X);
    const availableH = Math.max(100, vh - GALLERY_PREVIEW_MARGIN_Y * 2);

    const fitScale = Math.min(availableW / nw, availableH / nh);
    const finalW = Math.max(1, Math.floor(nw * fitScale));
    const finalH = Math.max(1, Math.floor(nh * fitScale));
    const topPx = Math.max(0, Math.round((vh - finalH) / 2));

    panel.style.setProperty('position', 'fixed', 'important');
    panel.style.setProperty('left', galleryRight + 'px', 'important');
    panel.style.setProperty('top', topPx + 'px', 'important');
    panel.style.setProperty('right', 'auto', 'important');
    panel.style.setProperty('bottom', 'auto', 'important');
    panel.style.setProperty('transform', 'translateY(0)', 'important');
    panel.style.setProperty('transform-origin', 'left top', 'important');
    panel.style.setProperty('margin', '0', 'important');
    panel.style.setProperty('padding', '0', 'important');
    panel.style.setProperty('box-sizing', 'border-box', 'important');
    panel.style.setProperty('overflow', 'hidden', 'important');
    panel.style.setProperty('display', 'block', 'important');
    panel.style.setProperty('width', finalW + 'px', 'important');
    panel.style.setProperty('height', finalH + 'px', 'important');
    panel.style.setProperty('max-width', 'none', 'important');
    panel.style.setProperty('max-height', 'none', 'important');
    panel.style.setProperty('visibility', 'visible', 'important');
    panel.style.setProperty('z-index', '15000', 'important');

    video.style.setProperty('position', 'absolute', 'important');
    video.style.setProperty('left', '0', 'important');
    video.style.setProperty('top', '0', 'important');
    video.style.setProperty('width', '100%', 'important');
    video.style.setProperty('height', '100%', 'important');
    video.style.setProperty('max-width', 'none', 'important');
    video.style.setProperty('max-height', 'none', 'important');
    video.style.setProperty('object-fit', 'contain', 'important');
    video.style.setProperty('display', 'block', 'important');
    video.style.setProperty('z-index', '1', 'important');

    const header = panel.querySelector('.panelControlBar');
    if (header) {
        header.style.setProperty('height', '0', 'important');
        header.style.setProperty('min-height', '0', 'important');
        header.style.setProperty('max-height', '0', 'important');
        header.style.setProperty('padding', '0', 'important');
        header.style.setProperty('margin', '0', 'important');
        header.style.setProperty('overflow', 'visible', 'important');
        header.style.setProperty('background', 'transparent', 'important');
        header.style.setProperty('border', 'none', 'important');
        header.querySelectorAll('*').forEach(child => {
            if (!child.classList.contains('dragClose')) {
                child.style.setProperty('display', 'none', 'important');
            }
        });
    }

    const closeBtn = panel.querySelector('.dragClose');
    if (closeBtn) {
        closeBtn.style.setProperty('display', 'inline-block', 'important');
        const btnH = closeBtn.offsetHeight || 30;
        closeBtn.style.setProperty('position', 'fixed', 'important');
        closeBtn.style.setProperty('left', '0', 'important');
        closeBtn.style.setProperty('top', `calc(50% - ${Math.round(btnH / 2)}px)`, 'important');
        closeBtn.style.setProperty('transform', `scale(calc(${GALLERY_PREVIEW_CLOSE_SCALE} * var(--exp-scale, 1)))`, 'important');
        closeBtn.style.setProperty('transform-origin', 'left center', 'important');
        closeBtn.style.setProperty('margin', '0', 'important');
        closeBtn.style.setProperty('z-index', '15001', 'important');
    }
}

// ============================================================
// 1. Blob URL / サムネイル DOM クリーンアップ補助
// ============================================================
function revokeTrackedBlobUrl(url, delayMs = 0) {
    if (!url || typeof url !== 'string' || !url.startsWith('blob:')) return;
    const runRevoke = () => {
        try {
            URL.revokeObjectURL(url);
        } catch (_) { /* ignore */ }
    };
    if (delayMs > 0) {
        setTimeout(runRevoke, delayMs);
    } else {
        runRevoke();
    }
}

function releaseGalleryThumbMedia(galleryEl, { keepCachedMap = true } = {}) {
    if (!galleryEl) return;

    // 非表示・オフスクリーン化されたサムネイルのメディア参照を解放
    const thumbs = galleryEl.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item');
    thumbs.forEach((thumb) => {
        const isOffscreen = thumb.dataset?.gicOffscreen === '1';
        const isHidden = thumb.style?.display === 'none';
        if (!isOffscreen && !isHidden) return;

        thumb.querySelectorAll('img').forEach((img) => {
            const src = img.getAttribute('src') || '';
            if (src.startsWith('blob:')) {
                revokeTrackedBlobUrl(src, 1000);
            }
            img.removeAttribute('src');
            img.removeAttribute('srcset');
            if (img.dataset) {
                delete img.dataset.gicPendingSrc;
                delete img.dataset.gicOrigSrc;
            }
        });
    });

    // ギャラリー完全クローズ時はキャッシュ済みサムネイル要素の blob 参照も切る
    if (!keepCachedMap) {
        galleryEl.querySelectorAll('img.gic-gallery-image-cached').forEach((img) => {
            const src = img.getAttribute('src') || '';
            if (src.startsWith('blob:')) {
                revokeTrackedBlobUrl(src, 1000);
            }
            img.removeAttribute('src');
            img.remove();
        });
    }
}

function purgeBlobCacheForChar(charName, fileName = null) {
    if (!charName || typeof _imgBlobUrlCache === 'undefined' || !_imgBlobUrlCache?.entries) return;
    const prefix = fileName ? `${charName}:${fileName}` : `${charName}:`;
    for (const [key, val] of [..._imgBlobUrlCache.entries()]) {
        if (key === prefix || key.startsWith(`${prefix}:`) || (!fileName && key.startsWith(prefix))) {
            if (typeof val === 'string' && val.startsWith('blob:')) {
                revokeTrackedBlobUrl(val, 500);
            }
            _imgBlobUrlCache.delete(key);
        }
    }
}

// キャラ切替時に前キャラ由来のBlob URL・Promiseキャッシュ・非表示DOMを解放する
function releaseGicMemoryForChar(charName) {
    if (!charName) return;
    const prefix = `${charName}:`;

    purgeBlobCacheForChar(charName);
    _gicKnownFilesByChar.delete(charName);

    for (const [key, url] of [..._thumbUrlCache.entries()]) {
        if (!key.startsWith(prefix)) continue;
        revokeTrackedBlobUrl(url, 500);
        _thumbUrlCache.delete(key);
    }

    for (const [key, promise] of [..._staticFrameCache.entries()]) {
        if (!key.startsWith(prefix)) continue;
        _staticFrameCache.delete(key);
        Promise.resolve(promise).then((url) => revokeTrackedBlobUrl(url, 0)).catch(() => {});
    }

    for (const key of [..._animatedMediaCache.keys()]) {
        if (key.startsWith(prefix)) _animatedMediaCache.delete(key);
    }

    for (const [key, url] of [..._previewUrlCache.entries()]) {
        if (!key.startsWith(prefix)) continue;
        revokeTrackedBlobUrl(url, 500);
        _previewUrlCache.delete(key);
    }

    if (window.__gicCacheWarmedFor === charName) window.__gicCacheWarmedFor = '';

    const gallery = document.getElementById('gallery');
    if (gallery && !isGalleryOpen()) {
        releaseGalleryThumbMedia(gallery, { keepCachedMap: false });
    }
}

function findGalleryHeaderControls() {
    const result = { header: null, trashIcon: null, checkIcon: null, refreshIcon: null, dropdown: null, folderInput: null, folderRow: null };
    const gallery = document.getElementById('gallery');
    if (!gallery) return result;

    const folderInput = gallery.querySelector('.gallery-folder-input');
    if (folderInput) {
        result.folderInput = folderInput;
        result.folderRow = folderInput.parentElement;
    }

    const headerCandidates = [
        gallery.querySelector('.dragTitle'),
        gallery.querySelector('.panelControlBar'),
        gallery.querySelector('.nGY2GalleryTop'),
    ].filter(Boolean);
    result.header = headerCandidates[0] || gallery;
    result.dropdown = result.header.querySelector('select');

    const iconCandidates = result.header.querySelectorAll('i[class*="fa-"], button, .menu_button, [role="button"], div[title], span');
    iconCandidates.forEach(el => {
        const cls = (el.className || '').toString().toLowerCase();
        const title = (el.getAttribute('title') || '').toLowerCase();
        const text = (el.textContent || '').trim();

        if (!result.trashIcon &&
            (cls.includes('fa-trash') || cls.includes('trash') ||
             title.includes('削除') || title.includes('delete') ||
             text === '🗑' || text === '🗑️')) {
            result.trashIcon = el.closest('button, .menu_button, [role="button"], div') || el;
            return;
        }
        if (!result.checkIcon &&
            (cls.includes('fa-check') || cls.includes('check') ||
             title.includes('確認') || title.includes('confirm') ||
             text === '✓' || text === '✔')) {
            result.checkIcon = el.closest('button, .menu_button, [role="button"], div') || el;
            return;
        }
        if (!result.refreshIcon &&
            (cls.includes('fa-rotate') || cls.includes('fa-sync') ||
             cls.includes('fa-redo') || cls.includes('refresh') ||
             title.includes('更新') || title.includes('refresh') ||
             text === '♺' || text === '🔄')) {
            result.refreshIcon = el.closest('button, .menu_button, [role="button"], div') || el;
            return;
        }
    });

    return result;
}

function extractImagePathFromItem(item) {
    if (!item) return null;

    let rawPath = null;

    // ★ 最優先: src インターセプタが img に保存した元 URL
    //   （src が data:/blob: に差し替えられていても、ここに元のサムネ URL が残っている）
    const img = item.querySelector('img');
    if (img) {
        const pending = img.dataset?.gicPendingSrc;
        if (pending) {
            const p = urlToServerPath(pending);
            if (p) rawPath = p;
        }
        if (!rawPath) {
            const origSrc = img.dataset?.gicOrigSrc;
            if (origSrc) {
                const p = urlToServerPath(origSrc);
                if (p) rawPath = p;
            }
        }
    }

    // 通常の属性（data-ngsrc / data-src / data-image）
    if (!rawPath) {
        const dataSrc = item.getAttribute('data-ngsrc')
            || item.getAttribute('data-src')
            || item.getAttribute('data-image');
        if (dataSrc) {
            const p = urlToServerPath(dataSrc);
            if (p) rawPath = p;
        }
    }

    // img の data-src / src（blob: や data: は urlToServerPath が null を返す）
    if (!rawPath && img) {
        const src = img.getAttribute('data-src') || img.getAttribute('src');
        if (src) {
            const p = urlToServerPath(src);
            if (p) rawPath = p;   // ★ null なら fall through
        }
    }

    // a href
    if (!rawPath) {
        const link = item.querySelector('a');
        if (link && link.getAttribute('href')) {
            const p = urlToServerPath(link.getAttribute('href'));
            if (p) rawPath = p;
        }
    }

    // title（サムネイル名 or 元ファイル名）
    if (!rawPath) {
        const title = item.getAttribute('title');
        if (title) {
            const p = urlToServerPath(title);
            if (p) rawPath = p;
        }
    }

    if (!rawPath) return null;

    // ★ サムネイル名 → 元ファイル名に変換
    //   例:
    //     xxx_img_thum.png → xxx.(元拡張子)
    //     xxx_mp4_thum.png → xxx.mp4
    //     xxx_webm_thum.png → xxx.webm
    //   ディスクには元画像しか存在しないため、必ず元名で削除する必要がある。
    const lastSlash = rawPath.lastIndexOf('/');
    const folder = lastSlash >= 0 ? rawPath.slice(0, lastSlash) : '';
    let fileName = lastSlash >= 0 ? rawPath.slice(lastSlash + 1) : rawPath;

    // 動画サムネ
    const vm = fileName.match(/^(.+)_(mp4|webm)_thum\.png$/i);
    if (vm) {
        fileName = `${vm[1]}.${vm[2].toLowerCase()}`;
    } else if (fileName.endsWith('_img_thum.png')) {
        // 画像サムネ: 逆引きマップから元ファイル名を取得
        let orig = null;
        try {
            if (window.GicApi?.resolveOriginalFileName) {
                orig = window.GicApi.resolveOriginalFileName(fileName);
            }
        } catch (e) { /* ignore */ }
        if (!orig && window.__gicListReverseMap?.has(fileName)) {
            orig = window.__gicListReverseMap.get(fileName);
        }
        if (!orig && _imgThumbReverseMap?.has(fileName)) {
            orig = _imgThumbReverseMap.get(fileName);
        }
        if (orig) {
            fileName = orig;
        } else {
            // 最終フォールバック: .png と仮定
            fileName = fileName.slice(0, -'_img_thum.png'.length) + '.png';
        }
    }

    // folder が無ければ charName で補完
    if (!folder) {
        const charName = getCurrentCharacterName();
        if (!charName) return null;
        return `user/images/${charName}/${fileName}`;
    }

    return `${folder}/${fileName}`;
}

function urlToServerPath(url) {
    if (!url || typeof url !== 'string') return null;
    if (url.startsWith('data:')) return null;
    if (url.startsWith('blob:')) return null;   // ★ 追加: blob: は実パスではない
    let path = url;
    try {
        const u = new URL(url, window.location.origin);
        path = u.pathname;
    } catch (e) { /* ignore */ }
    if (path.startsWith('/')) path = path.slice(1);
    try { path = decodeURIComponent(path); } catch (e) { /* ignore */ }
    return path;
}

function setGallerySortContainerVisible(visible) {
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    const dragTitle = gallery.querySelector('.dragTitle');
    if (!dragTitle) return;
    const sortContainer = dragTitle.querySelector(
        ':scope > .flex-container.alignItemsCenter:not(#gic-header-right-group)'
    );
    if (!sortContainer) return;

    if (visible) {
        sortContainer.style.removeProperty('display');
        sortContainer.style.removeProperty('visibility');
        sortContainer.style.removeProperty('pointer-events');
        sortContainer.style.removeProperty('opacity');
    } else {
        sortContainer.style.setProperty('display', 'none', 'important');
        sortContainer.style.setProperty('visibility', 'hidden', 'important');
        sortContainer.style.setProperty('pointer-events', 'none', 'important');
        sortContainer.style.setProperty('opacity', '0', 'important');
    }
}

function enterBulkDeleteMode() {
    if (_bulkDeleteMode) return;
    if (isPageSwitchStale()) forceResetPageSwitch('enter bulk mode');

    _bulkDeleteMode = true;
    _bulkDeleteSelected.clear();
    document.body.classList.add('gic-bulk-delete-mode');
    console.log('[GIC-Bulk] 一括選択モード開始');
    showBulkDeleteToast(
        (window.ExpI18n?.t('gic.toast.bulk_started', '一括選択モード — 画像クリックで選択'))
        || '一括選択モード — 画像クリックで選択'
    );
    updateBulkDeleteButton();
    updateBulkDeleteBanner();
    updateHeaderDeleteButtonState();
    setGallerySortContainerVisible(false);
}

// ============================================================
// 2. 一括選択・削除時の detached DOM 参照解放と Blob 回収
// ============================================================
function pruneStaleBulkSelections() {
    if (!_bulkDeleteSelected || typeof _bulkDeleteSelected.forEach !== 'function') return;
    for (const [el] of [..._bulkDeleteSelected.entries()]) {
        if (!el || !el.isConnected) {
            try { el?.classList?.remove?.('gic-bulk-selected'); } catch (_) { /* ignore */ }
            _bulkDeleteSelected.delete(el);
        }
    }
}

function exitBulkDeleteMode() {
    if (!_bulkDeleteMode) return;
    _bulkDeleteMode = false;
    pruneStaleBulkSelections();
    for (const [el] of [..._bulkDeleteSelected.entries()]) {
        try { el?.classList?.remove?.('gic-bulk-selected'); } catch (_) { /* ignore */ }
    }
    _bulkDeleteSelected.clear();
    document.body.classList.remove('gic-bulk-delete-mode');
    document.querySelectorAll('.gic-bulk-selected').forEach(el => el.classList.remove('gic-bulk-selected'));
    showBulkDeleteToast(
        (window.ExpI18n?.t('gic.toast.bulk_ended', '一括選択モードを終了しました'))
        || '一括選択モードを終了しました'
    );
    updateBulkDeleteButton();
    updateHeaderDeleteButtonState();
    setGallerySortContainerVisible(true);

    if (isPageSwitchStale()) forceResetPageSwitch('exit bulk mode');
    console.log('[GIC-Bulk] 一括選択モード終了');
}

function showBulkDeleteToast(message) {
    try {
        if (typeof window.toastr !== 'undefined' && typeof window.toastr.info === 'function') {
            window.toastr.info(message, 'Generate Image Controller', { timeOut: 2500, positionClass: 'toast-top-center' });
            return;
        }
    } catch (e) { /* fallthrough */ }

    const existing = document.getElementById('gic-bulk-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'gic-bulk-toast';
    toast.textContent = message;
    Object.assign(toast.style, {
        position: 'fixed', top: '80px', left: '50%', transform: 'translateX(-50%)',
        padding: '10px 20px', backgroundColor: '#ff3b30', color: '#ffffff',
        fontSize: '14px', fontWeight: 'bold', fontFamily: 'sans-serif',
        borderRadius: '6px', boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
        zIndex: '2147483647', pointerEvents: 'none',
        transition: 'opacity 0.3s ease', opacity: '1',
    });
    document.body.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 350);
    }, 2500);
}

function toggleBulkSelection(itemEl, evt) {
    if (!itemEl) return;
    if (evt) {
        if (evt.__gicBulkToggled) return;
        evt.__gicBulkToggled = true;
    }
    const path = extractImagePathFromItem(itemEl);
    if (_bulkDeleteSelected.has(itemEl)) {
        _bulkDeleteSelected.delete(itemEl);
        itemEl.classList.remove('gic-bulk-selected');
        console.log(`[GIC-Bulk] 選択解除: ${path || '(unknown)'}`);
    } else {
        _bulkDeleteSelected.set(itemEl, path);
        itemEl.classList.add('gic-bulk-selected');
        console.log(`[GIC-Bulk] 選択: ${path || '(unknown)'}`);
    }
    updateBulkDeleteButton();
    updateBulkDeleteBanner();
}



function togglePageBulkSelection() {
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    
    // 現在のページに表示されているサムネイルを取得
    // gicOffscreen !== '1' かつ display !== 'none' のもの
    const visibleThumbs = Array.from(gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item')).filter(thumb => {
        if (thumb.dataset.gicOffscreen === '1') return false;
        const cs = window.getComputedStyle(thumb);
        if (cs.display === 'none') return false;
        if (thumb.offsetWidth === 0 || thumb.offsetHeight === 0) return false;
        return true;
    });
    
    if (visibleThumbs.length === 0) return;
    
    // 全てが既に選択されているかチェック
    const allSelected = visibleThumbs.every(thumb => _bulkDeleteSelected.has(thumb));
    
    if (allSelected) {
        // 選択解除
        visibleThumbs.forEach(thumb => {
            if (_bulkDeleteSelected.has(thumb)) {
                _bulkDeleteSelected.delete(thumb);
                thumb.classList.remove('gic-bulk-selected');
            }
        });
    } else {
        // 選択
        visibleThumbs.forEach(thumb => {
            if (!_bulkDeleteSelected.has(thumb)) {
                const path = extractImagePathFromItem(thumb);
                _bulkDeleteSelected.set(thumb, path);
                thumb.classList.add('gic-bulk-selected');
            }
        });
    }
    
    updateBulkDeleteButton();
    updateBulkDeleteBanner();
}

function updateHeaderDeleteButtonState() {
    const btn = document.getElementById('gic-header-delete-button');
    if (!btn) return;

    const _t = (k, fb, p) => window.ExpI18n?.t(k, fb, p) ?? fb;

    if (_bulkDeleteMode) {
        btn.classList.add('gic-header-delete-active');
        if (_bulkDeleteSelected.size > 0) {
            btn.title = _t('gic.title.delete_header_ready',
                `選択中の ${_bulkDeleteSelected.size} 枚を削除`,
                { count: _bulkDeleteSelected.size });
        } else {
            btn.title = _t('gic.title.delete_header_select_first', '先に画像を選択してください');
        }
    } else {
        btn.classList.remove('gic-header-delete-active');
        btn.title = _t('gic.title.delete_header_disabled', '一括選択モードを開始すると使えます');
    }
}

function updateBulkDeleteButton() {
    const _t = (k, fb, p) => window.ExpI18n?.t(k, fb, p) ?? fb;
    const S = window.S || ((px) => px);
    const btn = document.getElementById('gic-bulk-delete-button');
    const refreshBtn = document.getElementById('gic-refresh-gallery-button');
    const floatingBtn = document.getElementById('gic-floating-bulk-exit');
    const keywordFilterDropdown = document.getElementById('gic-keyword-filter-dropdown');
    const pageBulkBtn = document.getElementById('gic-page-bulk-select-button');
    
    let text;
    if (!_bulkDeleteMode) {
        text = _t('gic.button.bulk_select', '一括選択');
    } else if (_bulkDeleteSelected.size > 0) {
        text = _t('gic.button.bulk_end_count', `選択終了 (${_bulkDeleteSelected.size})`, { count: _bulkDeleteSelected.size });
    } else {
        text = _t('gic.button.bulk_end', '選択終了');
    }
    
    if (btn) {
        btn.classList.remove('gic-bulk-delete-disabled');
        btn.disabled = false;
        btn.textContent = text;
        btn.style.setProperty('min-width', S(80) + 'px', 'important');
        btn.style.setProperty('box-sizing', 'border-box', 'important');
        btn.style.setProperty('text-align', 'center', 'important');
    }
    if (floatingBtn) floatingBtn.textContent = text;
    
    if (refreshBtn) {
        if (_bulkDeleteMode) {
            refreshBtn.style.setProperty('display', 'none', 'important');
            refreshBtn.style.setProperty('pointer-events', 'none', 'important');
        } else {
            refreshBtn.style.setProperty('display', 'inline-flex', 'important');
            refreshBtn.style.setProperty('pointer-events', 'auto', 'important');
        }
    }

    // ★ keywordFilterDropdown の表示制御
    if (keywordFilterDropdown) {
        if (_bulkDeleteMode) {
            keywordFilterDropdown.style.setProperty('display', 'none', 'important');
            keywordFilterDropdown.style.setProperty('pointer-events', 'none', 'important');
            keywordFilterDropdown.style.setProperty('min-width', '10px', 'important');
            keywordFilterDropdown.style.setProperty('max-width', '120px', 'important');
        } else {
            keywordFilterDropdown.style.setProperty('display', 'inline-flex', 'important');
            keywordFilterDropdown.style.setProperty('pointer-events', 'auto', 'important');
            keywordFilterDropdown.style.setProperty('min-width', '10px', 'important');
            keywordFilterDropdown.style.setProperty('max-width', '120px', 'important');
        }
    }

    // ★ pageBulkBtn の表示制御
    if (pageBulkBtn) {
        if (_bulkDeleteMode) {
            pageBulkBtn.style.setProperty('display', 'inline-flex', 'important');
            pageBulkBtn.style.setProperty('pointer-events', 'auto', 'important');
        } else {
            pageBulkBtn.style.setProperty('display', 'none', 'important');
            pageBulkBtn.style.setProperty('pointer-events', 'none', 'important');
        }
    }
    
    updateHeaderDeleteButtonState();
}

function updateBulkDeleteBanner() {
    if (!_bulkDeleteMode) return;
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    const _t = (k, fb, p) => window.ExpI18n?.t(k, fb, p) ?? fb;
    const count = _bulkDeleteSelected.size;
    const text = count > 0
        ? _t('gic.banner.bulk_selected',
             `一括選択中 — ${count} 枚（ドラッグで登録）`,
             { count })
        : _t('gic.banner.bulk_mode', '一括選択モード — 画像クリックで選択');
    gallery.style.setProperty('--gic-bulk-banner-text', `"${text}"`);
}

// ============================================================
// ★ ページ一括選択ボタン
// ============================================================
function createPageBulkSelectButton() {
    let btn = document.getElementById('gic-page-bulk-select-button');
    if (btn) return btn;
    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;
    const S = window.S || ((px) => px);
    btn = document.createElement('button');
    btn.id = 'gic-page-bulk-select-button';
    btn.type = 'button';
    btn.className = 'gic-page-bulk-select-button menu_button';
    btn.textContent = _t('gic.button.page_bulk_select', 'ページ一括');
    btn.title = _t('gic.title.page_bulk_select', '現在のページの画像をまとめて選択/解除');
    btn.style.setProperty('min-width', S(80) + 'px', 'important');
    btn.style.setProperty('height', S(28) + 'px', 'important');
    btn.style.setProperty('padding', `0 ${S(8)}px`, 'important');
    btn.style.setProperty('font-size', S(12) + 'px', 'important');
    btn.style.setProperty('border-radius', S(4) + 'px', 'important');
    btn.style.setProperty('box-sizing', 'border-box', 'important');
    btn.style.setProperty('text-align', 'center', 'important');
    btn.style.setProperty('margin', '0', 'important');
    btn.style.setProperty('flex', '0 0 auto', 'important');
    btn.style.setProperty('display', 'inline-flex', 'important');
    btn.style.setProperty('align-items', 'center', 'important');
    btn.style.setProperty('justify-content', 'center', 'important');
    btn.style.setProperty('vertical-align', 'middle', 'important');
    btn.style.setProperty('color', '#ffffff', 'important');
    btn.style.setProperty('background-color', '#0e2dc7', 'important');
    btn.style.setProperty('border', '1px solid #63b3ed', 'important');
    btn.style.setProperty('cursor', 'pointer', 'important');
    btn.style.setProperty('user-select', 'none', 'important');
    btn.style.setProperty('white-space', 'nowrap', 'important');
    btn.style.setProperty('opacity', '1', 'important');
    btn.style.setProperty('pointer-events', 'auto', 'important');
    btn.style.setProperty('transition', 'background-color 0.15s ease, opacity 0.15s ease', 'important');
    btn.style.setProperty('filter', 'grayscale(0.0)', 'important');
    btn.style.setProperty('font-weight', 'bold', 'important');
    
    btn.addEventListener('mouseenter', () => {
        btn.style.setProperty('background-color', '#3239e1', 'important');
    });
    btn.addEventListener('mouseleave', () => {
        btn.style.setProperty('background-color', '#0e2dc7', 'important');
    });
    
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        togglePageBulkSelection();
    });
    return btn;
}

function createBulkDeleteButton() {
    let btn = document.getElementById('gic-bulk-delete-button');
    if (btn) return btn;

    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;
    const S = window.S || ((px) => px);

    btn = document.createElement('button');
    btn.id = 'gic-bulk-delete-button';
    btn.type = 'button';
    btn.className = 'gic-bulk-delete-button';
    btn.textContent = _t('gic.button.bulk_select', '一括選択');
    btn.title = _t('gic.title.bulk_toggle', '一括選択モードの開始／終了');
    btn.style.setProperty('min-width', S(80) + 'px', 'important');
    btn.style.setProperty('box-sizing', 'border-box', 'important');
    btn.style.setProperty('text-align', 'center', 'important');
    btn.style.setProperty('height', S(28) + 'px', 'important');
    btn.style.setProperty('font-size', S(12) + 'px', 'important');
    btn.style.setProperty('padding', `0 ${S(8)}px`, 'important');
    btn.style.setProperty('border-radius', S(4) + 'px', 'important');
    btn.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
        if (_bulkDeleteMode) exitBulkDeleteMode();
        else enterBulkDeleteMode();
    });
    return btn;
}

// ============================================================
// ★ ギャラリーヘッダー用「🔄 更新」ボタン
//   クリックで manualRefreshGallery() を実行する。
//   ボタンは #gic-header-right-group 内に配置される。
// ============================================================
function createRefreshButton() {
    let btn = document.getElementById('gic-refresh-gallery-button');
    if (btn) return btn;

    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;
    const S = window.S || ((px) => px);

    btn = document.createElement('button');
    btn.id = 'gic-refresh-gallery-button';
    btn.type = 'button';
    btn.className = 'gic-refresh-gallery-button menu_button';
    btn.textContent = _t('gic.button.refresh', '🔄 更新');
    btn.title = _t('gic.title.refresh', 'ギャラリーを手動で更新（キャッシュをクリアして再読込）');

    btn.style.setProperty('min-width', S(60) + 'px', 'important');
    btn.style.setProperty('height', S(28) + 'px', 'important');
    btn.style.setProperty('padding', `0 ${S(8)}px`, 'important');
    btn.style.setProperty('margin', '0', 'important');
    btn.style.setProperty('flex', '0 0 auto', 'important');
    btn.style.setProperty('display', 'inline-flex', 'important');
    btn.style.setProperty('align-items', 'center', 'important');
    btn.style.setProperty('justify-content', 'center', 'important');
    btn.style.setProperty('font-size', S(12) + 'px', 'important');
    btn.style.setProperty('font-weight', 'bold', 'important');
    btn.style.setProperty('color', '#ffffff', 'important');
    btn.style.setProperty('background-color', '#2c5282', 'important');
    btn.style.setProperty('border', '1px solid #63b3ed', 'important');
    btn.style.setProperty('border-radius', S(4) + 'px', 'important');
    btn.style.setProperty('cursor', 'pointer', 'important');
    btn.style.setProperty('white-space', 'nowrap', 'important');
    btn.style.setProperty('box-sizing', 'border-box', 'important');

    btn.addEventListener('mouseenter', () => {
        if (btn.disabled) return;
        btn.style.setProperty('background-color', '#4299e1', 'important');
    });
    btn.addEventListener('mouseleave', () => {
        if (btn.disabled) return;
        btn.style.setProperty('background-color', '#2c5282', 'important');
    });

    btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (btn.disabled) return;

        btn.disabled = true;
        btn.textContent = _t('gic.button.refreshing', '更新中…');
        btn.style.setProperty('opacity', '0.6', 'important');
        btn.style.setProperty('cursor', 'wait', 'important');

        try {
            await manualRefreshGallery();
        } catch (err) {
            console.warn('[GIC] 手動リフレッシュエラー:', err);
        } finally {
            btn.disabled = false;
            btn.textContent = _t('gic.button.refresh', '🔄 更新');
            btn.style.setProperty('opacity', '1', 'important');
            btn.style.setProperty('cursor', 'pointer', 'important');
        }
    });

    return btn;
}

function ensureFloatingBulkButton() {
    let btn = document.getElementById('gic-floating-bulk-exit');
    if (btn) return btn;

    btn = document.createElement('button');
    btn.id = 'gic-floating-bulk-exit';
    btn.type = 'button';
    btn.textContent = '選択終了';
    btn.title = '一括選択モードを終了';
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (_bulkDeleteMode) exitBulkDeleteMode();
    });
    document.body.appendChild(btn);
    return btn;
}

function positionFloatingBulkButton() {
    if (!_bulkDeleteMode) return;
    const btn = document.getElementById('gic-floating-bulk-exit');
    const original = document.getElementById('gic-bulk-delete-button');
    if (!btn || !original) return;

    const rect = original.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    btn.style.setProperty('position', 'fixed', 'important');
    btn.style.setProperty('top', Math.round(rect.top) + 'px', 'important');
    btn.style.setProperty('left', Math.round(rect.left) + 'px', 'important');
    btn.style.setProperty('right', 'auto', 'important');
    btn.style.setProperty('bottom', 'auto', 'important');
    btn.style.setProperty('min-width', Math.round(rect.width) + 'px', 'important');
    btn.style.setProperty('height', Math.round(rect.height) + 'px', 'important');
    btn.style.setProperty('z-index', '2147483647', 'important');
}

// ============================================================
// ★ ギャラリーヘッダー用「🗑 削除」ボタン
//   通常は灰色・無効。一括選択モード中のみ赤・有効になる。
//   クリックで executeBulkDelete() を呼ぶ（内部で window.confirm）。
// ============================================================
function createHeaderDeleteButton() {
    let btn = document.getElementById('gic-header-delete-button');
    if (btn) return btn;

    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;
    const S = window.S || ((px) => px);

    btn = document.createElement('button');
    btn.id = 'gic-header-delete-button';
    btn.type = 'button';
    btn.className = 'gic-header-delete-button menu_button';
    btn.textContent = `🗑 ${_t('common.delete', '削除')}`;
    btn.title = _t('gic.title.delete_header_disabled', '一括選択モードを開始すると使えます');

    btn.style.setProperty('min-width', S(60) + 'px', 'important');
    btn.style.setProperty('height', S(28) + 'px', 'important');
    btn.style.setProperty('padding', `0 ${S(8)}px`, 'important');
    btn.style.setProperty('margin', '0', 'important');
    btn.style.setProperty('flex', '0 0 auto', 'important');
    btn.style.setProperty('display', 'inline-flex', 'important');
    btn.style.setProperty('align-items', 'center', 'important');
    btn.style.setProperty('justify-content', 'center', 'important');
    btn.style.setProperty('font-size', S(12) + 'px', 'important');
    btn.style.setProperty('font-weight', 'bold', 'important');
    btn.style.setProperty('color', '#ffffff', 'important');
    btn.style.setProperty('border-radius', S(4) + 'px', 'important');
    btn.style.setProperty('white-space', 'nowrap', 'important');
    btn.style.setProperty('box-sizing', 'border-box', 'important');

    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!_bulkDeleteMode) return;
        if (_bulkDeleteSelected.size === 0) {
            showBulkDeleteToast(window.ExpI18n?.t('gic.toast.bulk_no_selection',
                '削除する画像が選択されていません') ?? '削除する画像が選択されていません');
            return;
        }
        executeBulkDelete();
    });

    return btn;
}

function placeBulkDeleteButton(controls) {
    const { folderInput, folderRow, dropdown, header, checkIcon } = controls;
    const btn = createBulkDeleteButton();
    if (btn.parentElement) { updateBulkDeleteButton(); return; }

    // ★ チェックボタン(Change gallery folder)の直後に挿入
    //    ※ 非表示の場合はアンカーとして使わない（可視要素の直後に置く）
    if (checkIcon && checkIcon.parentElement &&
        checkIcon.style.display !== 'none') {
        if (folderInput) folderInput.classList.add('gic-bulk-shortened-input');
        checkIcon.insertAdjacentElement('afterend', btn);
        console.log('[GIC-Bulk] 一括選択ボタンをチェックボタンの直後に挿入');
        updateBulkDeleteButton();
        return;
    }

    // フォールバック: フォルダ入力欄の直後
    if (folderInput && folderInput.parentElement) {
        folderInput.classList.add('gic-bulk-shortened-input');
        folderInput.insertAdjacentElement('afterend', btn);
        console.log('[GIC-Bulk] 一括選択ボタンをフォルダ入力欄の直後に挿入');
        updateBulkDeleteButton();
        return;
    }
    if (folderRow) {
        folderRow.appendChild(btn);
        console.log('[GIC-Bulk] 一括選択ボタンをフォルダ行末尾に挿入');
        updateBulkDeleteButton();
        return;
    }
    if (dropdown && dropdown.parentElement) {
        dropdown.classList.add('gic-bulk-shrunk-dropdown');
        dropdown.parentElement.insertBefore(btn, dropdown);
        console.log('[GIC-Bulk] 一括選択ボタンをドロップダウンの直前に挿入');
        updateBulkDeleteButton();
        return;
    }
    if (header) {
        header.appendChild(btn);
        console.log('[GIC-Bulk] 一括選択ボタンをヘッダー末尾に挿入');
        updateBulkDeleteButton();
    }
}

// ============================================================
// ★ サムネイルパス → 元ファイルパス 変換
//   ギャラリーの削除操作でサムネ(_img_thum.png / _thum.png)だけが
//   削除されて元ファイルが残る問題を防ぐ
// ============================================================
function convertThumbPathToOriginal(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return rawPath;

    const cleaned = rawPath.replace(/^\/+/, '');
    const lastSlash = cleaned.lastIndexOf('/');
    const folder = lastSlash >= 0 ? cleaned.slice(0, lastSlash) : '';
    const fileName = lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;

    if (!fileName) return rawPath;

    let originalName = null;

    /* 画像サムネ: xxx_img_thum.png → xxx.(元拡張子) */
    if (fileName.endsWith(IMG_THUMB_SUFFIX)) {
        if (_imgThumbReverseMap.has(fileName)) {
            originalName = _imgThumbReverseMap.get(fileName);
        } else if (window.__gicListReverseMap?.has(fileName)) {
            originalName = window.__gicListReverseMap.get(fileName);
        } else {
            // 最終フォールバック: .png と仮定
            originalName = fileName.slice(0, -IMG_THUMB_SUFFIX.length) + '.png';
        }
    }
    /* 動画サムネ: xxx_mp4_thum.png / xxx_webm_thum.png → xxx.mp4 / xxx.webm */
    else if (/_thum\.png$/i.test(fileName)) {
        const m = fileName.match(/^(.+)_(mp4|webm)_thum\.png$/i);
        if (m) originalName = `${m[1]}.${m[2].toLowerCase()}`;
    }

    if (!originalName || originalName === fileName) return rawPath;
    return folder ? `${folder}/${originalName}` : originalName;
}

// ============================================================
// ★ 一括削除パスから元ファイル名を抽出
//    （JSON 編集画面のセルとの照合に使用）
// ============================================================
function extractFileNameFromBulkPath(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return null;
    const cleaned = rawPath.replace(/^\/+/, '');
    const lastSlash = cleaned.lastIndexOf('/');
    const name = lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned;
    if (!name) return null;
    if (!/\.(png|jpe?g|gif|webp|avif|bmp|mp4|webm)$/i.test(name)) return null;
    try { return decodeURIComponent(name); } catch (e) { return name; }
}

async function tryDeleteImage(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return { ok: false };
    const cleaned = rawPath.replace(/^\/+/, '');
    const noPrefix = cleaned.replace(/^user\/images\//, '');
    const justFile = noPrefix.split('/').pop();
    const candidates = [cleaned, '/' + cleaned, noPrefix, justFile];
    const seen = new Set();
    const uniqueCandidates = [];
    for (const c of candidates) {
        if (!c || seen.has(c)) continue;
        seen.add(c);
        uniqueCandidates.push(c);
    }

    for (const candidate of uniqueCandidates) {
        try {
            const resp = await fetch('/api/images/delete', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ path: candidate }),
            });
            if (resp.ok) {
                let data = null;
                try { data = await resp.json(); } catch (e) { /* ignore */ }
                if (data && data.error) {
                    console.log(`[GIC-Bulk] path="${candidate}" → APIエラー:`, data);
                    continue;
                }
                return { ok: true, usedPath: candidate };
            }
        } catch (e) { /* ignore */ }
    }
    return { ok: false };
}

async function executeBulkDelete() {
    const _t = (k, fb, p) => window.ExpI18n?.t(k, fb, p) ?? fb;

    if (_bulkDeleteSelected.size === 0) {
        console.warn('[GIC-Bulk] 選択された画像がありません');
        showBulkDeleteToast(_t('gic.toast.bulk_no_selection', '削除する画像が選択されていません'));
        return;
    }
    const count = _bulkDeleteSelected.size;
    const confirmMsg = _t(
        'gic.confirm.bulk_delete',
        `選択した ${count} 枚の画像を削除しますか？\nこの操作は取り消せません。`,
        { count }
    );
    if (!window.confirm(confirmMsg)) return;

    const paths = [];
    _bulkDeleteSelected.forEach(path => { if (path) paths.push(path); });
    if (paths.length === 0) { console.warn('[GIC-Bulk] 有効なパスがありません'); return; }

    const deletedFileNames = new Set();
    const currentCharName = getCurrentCharacterName();

    let successCount = 0, failCount = 0;
    for (const path of paths) {
        const originalPath = convertThumbPathToOriginal(path);
        let ok = false;

        if (originalPath !== path) {
            const origResult = await tryDeleteImage(originalPath);
            if (origResult.ok) {
                ok = true;
                console.log(`[GIC-Bulk] ✅ 元ファイル削除: ${origResult.usedPath}`);
                tryDeleteImage(path).catch(() => {});
            } else {
                console.warn(`[GIC-Bulk] ⚠️ 元ファイル削除に失敗: ${originalPath}`);
            }
        } else {
            const result = await tryDeleteImage(path);
            if (result.ok) {
                ok = true;
                console.log(`[GIC-Bulk] ✅ 削除: ${result.usedPath}`);
            }
        }

        if (ok) {
            successCount++;
            const fileName = extractFileNameFromBulkPath(originalPath);
            if (fileName) {
                deletedFileNames.add(fileName);
                // 削除済みファイルのメモリ/サムネキャッシュを無効化
                if (currentCharName) {
                    try {
                        _thumbExistCache?.delete?.(`/user/images/${currentCharName}/${fileName}`);
                        const origBlobUrl = _imgBlobUrlCache?.get?.(`${currentCharName}:${fileName}`);
                        if (origBlobUrl && origBlobUrl.startsWith('blob:')) {
                            setTimeout(() => { try { URL.revokeObjectURL(origBlobUrl); } catch (_) {} }, 30000);
                        }
                        const thumbBlobUrl = _imgBlobUrlCache?.get?.(`${currentCharName}:${fileName}:imgthumb`);
                        if (thumbBlobUrl && thumbBlobUrl.startsWith('blob:')) {
                            setTimeout(() => { try { URL.revokeObjectURL(thumbBlobUrl); } catch (_) {} }, 30000);
                        }
                        _imgBlobUrlCache?.delete?.(`${currentCharName}:${fileName}`);
                        _imgBlobUrlCache?.delete?.(`${currentCharName}:${fileName}:imgthumb`);
                        _imgThumbKnown?.delete?.(`${currentCharName}:${fileName}`);
                    } catch (_) { /* ignore */ }
                }
            }
        } else {
            failCount++;
        }
    }
    console.log(`[GIC-Bulk] 完了: 成功 ${successCount} / 失敗 ${failCount}`);

    if (deletedFileNames.size > 0 && currentCharName) {
        const fileNames = [...deletedFileNames];
        try {
            window.dispatchEvent(new CustomEvent('gic-image-deleted', {
                detail: { charName: currentCharName, fileNames }
            }));
            console.log(
                `[GIC-Bulk] 📢 gic-image-deleted を発火: ${fileNames.length} 件 ` +
                `(char="${currentCharName}")`
            );
        } catch (e) {
            console.warn('[GIC-Bulk] gic-image-deleted 発火失敗:', e);
        }
    }

    if (lastGeneratedImageUrl) {
        const targetNormalized = (() => {
            try { return decodeURIComponent(lastGeneratedImageUrl).split('?')[0].split('#')[0]; }
            catch (e) { return lastGeneratedImageUrl.split('?')[0].split('#')[0]; }
        })();
        let shouldClear = false;
        for (const p of paths) {
            const pNormalized = (() => {
                try { return decodeURIComponent(p).split('?')[0].split('#')[0]; }
                catch (e) { return p.split('?')[0].split('#')[0]; }
            })();
            if (targetNormalized === pNormalized) {
                shouldClear = true;
                break;
            }
        }
        if (shouldClear) {
            lastGeneratedImageUrl = null;
            savePersistedState();
            console.log('[GIC] 削除対象が現在表示中の背景画像と一致 → lastGeneratedImageUrl をクリア');
        }
    }

    const savedState = captureGalleryUiState();
    exitBulkDeleteMode();
    await refreshGalleryAfterBulkDelete(savedState, false);
}

async function refreshGalleryAfterBulkDelete(savedState, shouldReopenStjEditor = false) {
    if (!shouldReopenStjEditor && typeof _gicBeginPreserveStjEditor === 'function') {
        _gicBeginPreserveStjEditor();
    }
    window.StjAutoExport?.suppress?.('refreshGalleryAfterBulkDelete');

    try {
        try {
            closeGalleryProgrammatically();
        } catch (e) {
            console.warn('[GIC] 一括削除後のギャラリークローズ失敗:', e);
        }

        await waitForCondition(
            () => !isGalleryOpen() && !document.getElementById('gallery')?.classList.contains('gic-page-switching'),
            { timeoutMs: 1200, intervalMs: 80 }
        );

        // クローズ判定キャッシュと開閉状態をリセットして再オープンをブロックさせない
        if (typeof _galleryOpenCache !== 'undefined') {
            _galleryOpenCache = { value: false, timestamp: 0 };
        }
        if (typeof lastGalleryStateForGic !== 'undefined') {
            lastGalleryStateForGic = null;
        }
        if (typeof window.__gicMarkPendingReopen === 'function') {
            window.__gicMarkPendingReopen();
        }
        if (typeof window.__gicMarkUserOpened === 'function') {
            window.__gicMarkUserOpened();
        }

        openGalleryFromGic(true);

        await waitForCondition(
            () => {
                if (isGalleryOpen()) return true;
                const g = document.getElementById('gallery');
                if (!g) return false;
                const cs = window.getComputedStyle(g);
                return cs.display !== 'none' && cs.visibility !== 'hidden';
            },
            { timeoutMs: 3000, intervalMs: 100 }
        );

        await waitForCondition(
            () => {
                const g = document.getElementById('gallery');
                if (!g) return false;
                return g.querySelectorAll(
                    '.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage'
                ).length > 0;
            },
            { timeoutMs: 2500, intervalMs: 100 }
        );

        try {
            if (typeof window.__gicClearPendingReopen === 'function') {
                window.__gicClearPendingReopen();
            }
            await restoreGalleryUiState(savedState);
            _paginationSnapshot = { count: -1, since: 0, stable: true };
            _lastPagerSignature = '';
            _galleryTotalPagesCache = 0;
            if (typeof lastGalleryStateForGic !== 'undefined') {
                lastGalleryStateForGic = null;
            }
            syncGalleryButtonVisibility();
            applyPageNumbers();
            applyGalleryLayout();

            // nanogallery2 のテンプレート展開完了後にレイアウトを再同期
            setTimeout(() => {
                try {
                    if (isGalleryOpen()) {
                        applyGalleryWindowLayout();
                        enforceGalleryGridLayout();
                        applyPageNumbers();
                        restructureGalleryHeader();
                    }
                } catch (_) { /* ignore */ }
            }, 150);

            console.log('[GIC] ✅ 一括削除後のギャラリー再起動完了 (STJEditor 保護維持)');
        } catch (e) {
            console.warn('[GIC] 一括削除後の状態復元失敗:', e);
        }

        if (shouldReopenStjEditor && typeof window.STJEditor?.open === 'function') {
            try {
                window.STJEditor.open();
                console.log('[GIC] 一括削除後に STJEditor を再オープンしました');
            } catch (e) {
                console.warn('[GIC] STJEditor 再オープン失敗:', e);
            }
        }
    } finally {
        if (typeof window.__gicClearPendingReopen === 'function') {
            window.__gicClearPendingReopen();
        }
        if (typeof window.StjAutoExport?.suppressFor === 'function') {
            window.StjAutoExport.suppressFor(4000);
        }
        if (typeof window.StjAutoExport?.resume === 'function') {
            window.StjAutoExport.resume('refreshGalleryAfterBulkDelete');
        }
        if (!shouldReopenStjEditor && typeof _gicEndPreserveStjEditor === 'function') {
            _gicEndPreserveStjEditor();
        }
    }
}

function captureGalleryUiState() {
    const state = { pageIndex: 0, scrollTop: 0, pagerWindowStart: _paginationWindowStart };
    const dots = document.querySelectorAll('.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage');
    const currentIdx = Array.from(dots).findIndex(d => d.classList.contains('nGY2paginationRectangleCurrentPage'));
    state.pageIndex = currentIdx >= 0 ? currentIdx : 0;
    const ng2 = document.querySelector('.nGY2Gallery');
    if (ng2) state.scrollTop = ng2.scrollTop || 0;
    return state;
}

async function restoreGalleryUiState(state) {
    if (!state) return;
    const dots = document.querySelectorAll('.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage');
    if (dots.length > 0) {
        const targetIdx = Math.max(0, Math.min(state.pageIndex, dots.length - 1));
        const dot = dots[targetIdx];
        if (dot && !dot.classList.contains('nGY2paginationRectangleCurrentPage')) {
            try {
                dot.click();
                await wait(300);
            } catch (e) { /* ignore */ }
        }
    }
    if (state.scrollTop) {
        const ng2 = document.querySelector('.nGY2Gallery');
        if (ng2) ng2.scrollTop = state.scrollTop;
    }
    if (typeof state.pagerWindowStart === 'number') _paginationWindowStart = state.pagerWindowStart;
}

// ============================================================
// ★ ネイティブ 🗑 ボタン（ST 標準の Delete mode）の表示制御
//   一括選択モード中のみ表示し、それ以外では完全非表示・クリック不可
// ============================================================
const NATIVE_TRASH_SELECTORS = [
    '.right_menu_button[title="Delete mode"]',
    '.right_menu_button[title*="Delete" i]',
    '.right_menu_button[title*="削除"]',
    '.right_menu_button.fa-trash',
    '.right_menu_button[class*="fa-trash"]',
].join(', ');

function setNativeTrashButtonVisible(visible) {
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    gallery.querySelectorAll(NATIVE_TRASH_SELECTORS).forEach(btn => {
        if (visible) {
            btn.style.removeProperty('display');
            btn.style.removeProperty('visibility');
            btn.style.removeProperty('opacity');
            btn.style.setProperty('pointer-events', 'auto', 'important');
            // ★ rightGroup の gap に任せるため margin は 0
            btn.style.setProperty('margin', '0', 'important');
        } else {
            // ★ visibility:hidden でレイアウトスペースを保持
            btn.style.removeProperty('display');
            btn.style.setProperty('visibility', 'hidden', 'important');
            btn.style.setProperty('opacity', '0', 'important');
            btn.style.setProperty('pointer-events', 'none', 'important');
            btn.style.setProperty('margin', '0', 'important');
        }
    });
}

function installBulkDeleteDocumentHandlers() {
    const FLAG = 'gicBulkDocHandlersInstalled';
    if (document.body.dataset[FLAG] === 'true') return;
    document.body.dataset[FLAG] = 'true';

    const TRASH_SELECTOR = [
        'i.fa-trash', 'i.fa-trash-can', 'i[class*="fa-trash"]', '[class*="trash"]',
        'button[title*="elete"]', 'button[title*="rash"]', 'button[title*="削除"]',
        'div[title*="elete"]', 'div[title*="rash"]', 'div[title*="削除"]',
    ].join(',');

    const inGallery = (el) => {
        const gallery = document.getElementById('gallery');
        return gallery && el && gallery.contains(el);
    };

    const SKIP_UI_SELECTOR = [
        '.dragTitle', '.panelControlBar', '.right_menu_button', '.menu_button',
        'button', 'input', 'select', '.nGY2GalleryBottom',
        '.nGY2ConsoleParent', '.gallery-sort-select',
        '.gic-bulk-delete-button', '.dragClose'
    ].join(',');

    const findItem = (target, clientX, clientY) => {
        const gallery = document.getElementById('gallery');
        if (!gallery) return null;
        if (target && target !== gallery && gallery.contains(target)) {
            const thumb = target.closest('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item, [data-ngsrc]');
            if (thumb && thumb !== gallery && gallery.contains(thumb)) return thumb;
        }
        if (clientX != null && clientY != null) {
            const candidates = gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1');
            for (const el of candidates) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0 &&
                    clientX >= r.left && clientX <= r.right &&
                    clientY >= r.top && clientY <= r.bottom) return el;
            }
        }
        return null;
    };

    window.addEventListener('click', (e) => {
        if (!e.isTrusted) return;
        if (Date.now() < (window.__gicNoLayoutUntil || 0)) return;
        if (!inGallery(e.target)) return;

        // ヘッダー削除ボタンは createHeaderDeleteButton() の直接クリックハンドラで処理する
        if (_bulkDeleteMode) {
            if (e.target.closest(SKIP_UI_SELECTOR)) return;
            const item = findItem(e.target, e.clientX, e.clientY);
            if (item) {
                e.stopPropagation();
                e.preventDefault();
                toggleBulkSelection(item, e);
            }
        }
    }, true);

    console.log('[GIC-Bulk] クリックハンドラをインストール');
}

function removeBulkOverlays() {
    document.querySelectorAll('.gic-bulk-overlay').forEach(el => el.remove());
}
function setupBulkDelete() {
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    const controls = findGalleryHeaderControls();
    placeBulkDeleteButton(controls);

    // ネイティブ 🗑 ボタンは CSS で常時非表示のため、ここでの同期は不要

    if (!_bulkDeleteHeaderObserver && controls.header) {
        _bulkDeleteHeaderObserver = new MutationObserver(() => {
            const c = findGalleryHeaderControls();
            if (!document.getElementById('gic-bulk-delete-button') &&
                (c.folderInput || c.folderRow || c.dropdown)) {
                placeBulkDeleteButton(c);
            }
        });
        _bulkDeleteHeaderObserver.observe(controls.header, { childList: true, subtree: true });
    }

    if (controls.folderRow && !controls.folderRow.dataset.gicBulkRowObserved) {
        controls.folderRow.dataset.gicBulkRowObserved = 'true';
        const rowObserver = new MutationObserver(() => {
            if (!document.getElementById('gic-bulk-delete-button')) {
                const c = findGalleryHeaderControls();
                if (c.folderInput || c.folderRow) placeBulkDeleteButton(c);
            }
        });
        rowObserver.observe(controls.folderRow, { childList: true, subtree: true });
    }
}

function restructureGalleryHeader() {
    const gallery = document.getElementById('gallery');
    if (!gallery) return;
    const dragTitle = gallery.querySelector('.dragTitle');
    if (!dragTitle) return;
    const S = window.S || ((px) => px);

    dragTitle.querySelectorAll(':scope > span').forEach(span => {
        const txt = (span.textContent || '').trim();
        if (/^image\s*gallery$/i.test(txt)) span.remove();
    });

    const folderInput = gallery.querySelector('.gallery-folder-input');
    const bulkBtn     = document.getElementById('gic-bulk-delete-button');
    const checkBtn    = gallery.querySelector('.right_menu_button[title="Change gallery folder"]');
    const recycleBtn  = gallery.querySelector('.right_menu_button[title="Restore gallery folder"]');

    let flexContainer = folderInput?.closest('.flex-container.alignItemsCenter') || null;
    if (!flexContainer) {
        flexContainer = dragTitle.querySelector(':scope > .flex-container.alignItemsCenter');
    }

    dragTitle.style.setProperty('display', 'flex', 'important');
    dragTitle.style.setProperty('flex-direction', 'row', 'important');
    dragTitle.style.setProperty('flex-wrap', 'nowrap', 'important');
    dragTitle.style.setProperty('align-items', 'center', 'important');
    dragTitle.style.setProperty('width', '100%', 'important');
    dragTitle.style.setProperty('box-sizing', 'border-box', 'important');

    let rightGroup = dragTitle.querySelector(':scope > #gic-header-right-group');
    if (!rightGroup) {
        rightGroup = document.createElement('div');
        rightGroup.id = 'gic-header-right-group';
        dragTitle.appendChild(rightGroup);
    }
    rightGroup.style.setProperty('display', 'flex', 'important');
    rightGroup.style.setProperty('flex-direction', 'row', 'important');
    rightGroup.style.setProperty('flex-wrap', 'nowrap', 'important');
    rightGroup.style.setProperty('align-items', 'center', 'important');
    rightGroup.style.setProperty('justify-content', 'flex-end', 'important');
    rightGroup.style.setProperty('gap', S(6) + 'px', 'important');
    rightGroup.style.setProperty('flex', '0 0 auto', 'important');
    rightGroup.style.setProperty('width', 'fit-content', 'important');
    rightGroup.style.setProperty('margin-left', 'auto', 'important');
    rightGroup.style.setProperty('margin-right', S(15) + 'px', 'important');
    rightGroup.style.setProperty('box-sizing', 'border-box', 'important');

    // ★ ここで新しいボタンを作成
    const refreshBtn            = createRefreshButton();
    const headerDeleteBtn       = createHeaderDeleteButton();
    const keywordFilterDropdown = createKeywordFilterDropdown();
    const pageBulkBtn           = createPageBulkSelectButton();
    
    // ★ オプションを更新
    updateKeywordFilterDropdownOptions();

    // ★ 要素を rightGroup に追加
    [flexContainer, refreshBtn, keywordFilterDropdown, pageBulkBtn, bulkBtn, headerDeleteBtn].forEach(el => {
        if (el && el.parentNode !== rightGroup) rightGroup.appendChild(el);
    });

    // ★ 順序を強制: refreshBtn -> keywordFilterDropdown -> pageBulkBtn -> bulkBtn -> headerDeleteBtn
    if (refreshBtn && keywordFilterDropdown && refreshBtn.nextElementSibling !== keywordFilterDropdown) {
        rightGroup.insertBefore(keywordFilterDropdown, refreshBtn.nextSibling);
    }
    if (keywordFilterDropdown && pageBulkBtn && keywordFilterDropdown.nextElementSibling !== pageBulkBtn) {
        rightGroup.insertBefore(pageBulkBtn, keywordFilterDropdown.nextSibling);
    }
    if (pageBulkBtn && bulkBtn && pageBulkBtn.nextElementSibling !== bulkBtn) {
        rightGroup.insertBefore(bulkBtn, pageBulkBtn.nextSibling);
    }
    if (bulkBtn && headerDeleteBtn && bulkBtn.nextElementSibling !== headerDeleteBtn) {
        rightGroup.insertBefore(headerDeleteBtn, bulkBtn.nextSibling);
    }

    if (flexContainer) {
        flexContainer.style.setProperty('flex', '0 0 auto', 'important');
        flexContainer.style.setProperty('width', '0', 'important');
        flexContainer.style.setProperty('min-width', '0', 'important');
        flexContainer.style.setProperty('max-width', '0', 'important');
        flexContainer.style.setProperty('margin', '0', 'important');
        flexContainer.style.setProperty('padding', '0', 'important');
        flexContainer.style.setProperty('overflow', 'hidden', 'important');
    }

    [folderInput, checkBtn, recycleBtn].forEach(el => {
        if (!el) return;
        el.style.setProperty('display', 'none', 'important');
        el.style.setProperty('pointer-events', 'none', 'important');
        el.style.setProperty('visibility', 'hidden', 'important');
        el.setAttribute('tabindex', '-1');
        el.setAttribute('aria-hidden', 'true');
        el.setAttribute('draggable', 'false');
    });

    if (bulkBtn) {
        bulkBtn.style.setProperty('position', 'relative', 'important');
        bulkBtn.style.setProperty('z-index', '200', 'important');
        bulkBtn.style.setProperty('pointer-events', 'auto', 'important');
        bulkBtn.style.setProperty('min-width', S(100) + 'px', 'important');
        bulkBtn.style.setProperty('height', S(28) + 'px', 'important');
        bulkBtn.style.setProperty('padding', `0 ${S(8)}px`, 'important');
        bulkBtn.style.setProperty('font-size', S(12) + 'px', 'important');
        bulkBtn.style.setProperty('border-radius', S(4) + 'px', 'important');
        bulkBtn.style.setProperty('box-sizing', 'border-box', 'important');
        bulkBtn.style.setProperty('text-align', 'center', 'important');
        bulkBtn.style.setProperty('margin', '0', 'important');
        bulkBtn.style.setProperty('flex', '0 0 auto', 'important');
        bulkBtn.style.setProperty('display', 'inline-flex', 'important');
        bulkBtn.style.setProperty('vertical-align', 'middle', 'important');
    }

    if (refreshBtn) {
        refreshBtn.style.setProperty('position', 'relative', 'important');
        refreshBtn.style.setProperty('z-index', '200', 'important');
        refreshBtn.style.setProperty('margin', '0', 'important');
        refreshBtn.style.setProperty('flex', '0 0 auto', 'important');
        refreshBtn.style.setProperty('min-width', S(90) + 'px', 'important');
        refreshBtn.style.setProperty('height', S(28) + 'px', 'important');
        refreshBtn.style.setProperty('padding', `0 ${S(8)}px`, 'important');
        refreshBtn.style.setProperty('font-size', S(12) + 'px', 'important');
        refreshBtn.style.setProperty('border-radius', S(4) + 'px', 'important');
        if (_bulkDeleteMode) {
            refreshBtn.style.setProperty('display', 'none', 'important');
            refreshBtn.style.setProperty('pointer-events', 'none', 'important');
        } else {
            refreshBtn.style.setProperty('display', 'inline-flex', 'important');
            refreshBtn.style.setProperty('pointer-events', 'auto', 'important');
        }
    }

    // ★ keywordFilterDropdown の表示制御
    if (keywordFilterDropdown) {
        if (_bulkDeleteMode) {
            keywordFilterDropdown.style.setProperty('display', 'none', 'important');
            keywordFilterDropdown.style.setProperty('pointer-events', 'none', 'important');
        } else {
            keywordFilterDropdown.style.setProperty('display', 'inline-flex', 'important');
            keywordFilterDropdown.style.setProperty('pointer-events', 'auto', 'important');
        }
    }

    // ★ pageBulkBtn の表示制御
    if (pageBulkBtn) {
        if (_bulkDeleteMode) {
            pageBulkBtn.style.setProperty('display', 'inline-flex', 'important');
            pageBulkBtn.style.setProperty('pointer-events', 'auto', 'important');
        } else {
            pageBulkBtn.style.setProperty('display', 'none', 'important');
            pageBulkBtn.style.setProperty('pointer-events', 'none', 'important');
        }
    }

    if (headerDeleteBtn) {
        headerDeleteBtn.style.setProperty('position', 'relative', 'important');
        headerDeleteBtn.style.setProperty('z-index', '200', 'important');
        headerDeleteBtn.style.setProperty('margin', '0', 'important');
        headerDeleteBtn.style.setProperty('flex', '0 0 auto', 'important');
        headerDeleteBtn.style.setProperty('display', 'inline-flex', 'important');
        headerDeleteBtn.style.setProperty('min-width', S(90) + 'px', 'important');
        headerDeleteBtn.style.setProperty('height', S(28) + 'px', 'important');
        headerDeleteBtn.style.setProperty('padding', `0 ${S(8)}px`, 'important');
        headerDeleteBtn.style.setProperty('font-size', S(12) + 'px', 'important');
        headerDeleteBtn.style.setProperty('border-radius', S(4) + 'px', 'important');
    }

    dragTitle.querySelectorAll(':scope > .flex-container.alignItemsCenter:not(#gic-header-right-group) .gallery-sort-select').forEach(el => {
        el.style.setProperty('font-size', S(14) + 'px', 'important');
        el.style.setProperty('height', S(28) + 'px', 'important');
        el.style.setProperty('min-height', S(28) + 'px', 'important');
        el.style.setProperty('padding', `0 ${S(6)}px`, 'important');
        el.style.setProperty('border-radius', S(4) + 'px', 'important');
        el.style.setProperty('box-sizing', 'border-box', 'important');
    });
    dragTitle.querySelectorAll(':scope > .flex-container.alignItemsCenter:not(#gic-header-right-group) .menu_button.menu_button_icon').forEach(el => {
        el.style.setProperty('font-size', S(14) + 'px', 'important');
        el.style.setProperty('height', S(28) + 'px', 'important');
        el.style.setProperty('min-height', S(28) + 'px', 'important');
        el.style.setProperty('padding', `0 ${S(8)}px`, 'important');
        el.style.setProperty('border-radius', S(4) + 'px', 'important');
        el.style.setProperty('box-sizing', 'border-box', 'important');
        el.style.setProperty('display', 'inline-flex', 'important');
        el.style.setProperty('align-items', 'center', 'important');
        el.style.setProperty('gap', S(4) + 'px', 'important');
    });

    updateHeaderDeleteButtonState();

    gallery.querySelectorAll('.flex-container.alignItemsCenter').forEach(c => {
        if (c === flexContainer) return;
        if (c.children.length === 0 && !c.textContent.trim()) c.remove();
    });
}

// ============================================================
// 3. グリッド配置とページ切替時のオフスクリーン要素整理
// ============================================================
function enforceGalleryGridLayout() {
    const gallery = document.getElementById('gallery');
    if (!gallery) return;

    const allThumbs = Array.from(gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item'));
    if (allThumbs.length === 0) return;

    const S = window.S || ((px) => px);
    const COLS = 3;
    const MAX_ROWS = 4;
    const MAX_VISIBLE = COLS * MAX_ROWS; // 3列 × 4行 = 最大12枚
    const H_GAP = 0;
    const V_GAP = 0;
    const RIGHT_EXTRA = 0;
    const TOP_PADDING = S(6);
    const PAGER_RESERVE = S(70);
    const THUMB_MAX = S(180);
    const THUMB_MIN = S(120);

    const galleryRect0 = gallery.getBoundingClientRect();
    const halfH = galleryRect0.height / 2;
    let headerBottom = 0;
    [
        '.dragTitle', '.panelControlBar', '.nGY2GalleryTop', '.nGY2GalleryHeader',
        '.gallery-folder-input', '.gallery-sort-select', '.gic-bulk-delete-button'
    ].forEach(sel => {
        gallery.querySelectorAll(sel).forEach(h => {
            const r = h.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
                const b = r.bottom - galleryRect0.top;
                if (b > 0 && b < halfH && b > headerBottom) headerBottom = b;
            }
        });
    });

    const headerH = Math.max(S(40), Math.ceil(headerBottom) + S(6));
    const containerW = Math.max(100, Math.round(galleryRect0.width) || 830);
    const containerH = Math.max(100, Math.round(galleryRect0.height) || 922);
    const availH = containerH - headerH - PAGER_RESERVE;
    const maxThumbByH = Math.floor((containerH - headerH - (MAX_ROWS - 1) * V_GAP) / MAX_ROWS);
    const THUMB = Math.min(THUMB_MAX, Math.max(THUMB_MIN, maxThumbByH));

    const candidateThumbs = allThumbs.filter(thumb => {
        const title = (thumb.getAttribute('title') || '').trim();
        if (title.endsWith('_thum_img_thum.png')) {
            thumb.style.setProperty('display', 'none', 'important');
            return false;
        }
        const cs = window.getComputedStyle(thumb);
        if (cs.display === 'none') return false;
        return true;
    });

    if (candidateThumbs.length === 0) return;

    const visibleThumbs = candidateThumbs.slice(0, MAX_VISIBLE);
    const overflowThumbs = candidateThumbs.slice(MAX_VISIBLE);

    // ページ枠外のサムネイルは描画対象外とし、保持していた blob 参照も外す
    overflowThumbs.forEach(thumb => {
        thumb.dataset.gicOffscreen = '1';
        thumb.style.setProperty('display', 'none', 'important');
        thumb.querySelectorAll('img.gic-gallery-image-cached').forEach(img => {
            const src = img.getAttribute('src') || '';
            if (src.startsWith('blob:')) revokeTrackedBlobUrl(src, 1000);
            img.remove();
        });
    });

    const totalRows = Math.min(Math.ceil(visibleThumbs.length / COLS), MAX_ROWS);
    const gridW = COLS * THUMB + (COLS - 1) * H_GAP;
    const gridH = totalRows * THUMB + Math.max(0, totalRows - 1) * V_GAP;
    const usableW = Math.max(gridW, containerW - RIGHT_EXTRA);
    const offsetX = Math.max(0, Math.floor((usableW - gridW) / 2));
    const offsetY = TOP_PADDING;
    const containerInnerH = Math.max(gridH + offsetY, availH);

    const parent = visibleThumbs[0].parentElement;
    const galleryEl = gallery.querySelector('.nGY2Gallery');
    const subEl = gallery.querySelector('.nGY2GallerySub');

    if (galleryEl) {
        Object.assign(galleryEl.style, {
            position: 'absolute',
            top: headerH + 'px',
            left: '0',
            width: containerW + 'px',
            height: containerInnerH + 'px',
            margin: '0',
            padding: '0',
            overflow: 'hidden',
            boxSizing: 'border-box',
        });
    }

    [subEl, parent].forEach(el => {
        if (!el || el === galleryEl) return;
        Object.assign(el.style, {
            position: 'relative',
            top: '0',
            left: '0',
            width: containerW + 'px',
            height: containerInnerH + 'px',
            margin: '0',
            padding: '0',
            overflow: 'hidden',
            boxSizing: 'border-box',
        });
    });

    const charName = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';

    visibleThumbs.forEach((thumb, i) => {
        const row = Math.floor(i / COLS);
        const col = i % COLS;
        const left = offsetX + col * (THUMB + H_GAP);
        const top = offsetY + row * (THUMB + V_GAP);

        if (thumb.dataset.gicOffscreen === '1') {
            delete thumb.dataset.gicOffscreen;
            thumb.style.removeProperty('display');
        }

        Object.assign(thumb.style, {
            position: 'absolute',
            left: left + 'px',
            top: top + 'px',
            width: THUMB + 'px',
            height: THUMB + 'px',
            margin: '0',
            padding: '0',
            transform: 'none',
            overflow: 'hidden',
            boxSizing: 'border-box',
            backgroundColor: '#000',
            opacity: '1',
        });

        try {
            if (!charName) return;
            const title = (thumb.getAttribute('title') || '').trim();
            if (!title || isVideoFile(title) || title.endsWith('_thum_img_thum.png')) return;
            if (_failedThumbs.has(title)) return;
            const orig = resolveOriginalFileName(title);
            if (!orig || !/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(orig)) return;
            const hasCached = thumb.querySelector('.gic-gallery-image-cached');
            if (hasCached && hasCached.src && hasCached.src.startsWith('blob:')) return;
            const cachedUrl = _imgBlobUrlCache.get(`${charName}:${orig}:imgthumb`);
            if (cachedUrl) {
                applyThumbnailBlobImmediately(thumb, cachedUrl);
                thumb.dataset.gicImageReady = '1';
            }
        } catch (_) { /* ignore */ }
    });

    pruneStaleBulkSelections();
}

// ============================================================
// ★ ページ切替: 待機時間短縮版
//    ★ キャッシュ済みのみ即適用（生成待ちなし）
//    ★ 未キャッシュは setupImmediateThumbCacheInterceptor が非同期処理
// ============================================================
async function handlePageSwitchAsync() {
    // ★ スタックしていれば強制リセット
    if (isPageSwitchStale()) {
        forceResetPageSwitch('stale state detected');
    }

    if (_pageSwitchInProgress) return;
    _pageSwitchInProgress = true;
    _pageSwitchStartTime = Date.now();

    const gallery = document.getElementById('gallery');
    if (!gallery) {
        _pageSwitchInProgress = false;
        _pageSwitchStartTime = 0;
        return;
    }

    gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item').forEach(t => {
        t.style.removeProperty('visibility');
    });

    gallery.classList.add('gic-page-switching');

    const thumbContainer = gallery.querySelector('.nGY2GallerySub')
                        || gallery.querySelector('.nGY2Gallery');
    let origVisibility = '';
    if (thumbContainer) {
        origVisibility = thumbContainer.style.getPropertyValue('visibility') || '';
        thumbContainer.style.setProperty('visibility', 'hidden', 'important');
    }

    try {
        const startTime = Date.now();
        const MAX_WAIT = 1000;
        let lastSig = '';
        let stableFrames = 0;
        while (Date.now() - startTime < MAX_WAIT) {
            await new Promise(r => requestAnimationFrame(r));

            const allThumbs = Array.from(gallery.querySelectorAll(
                '.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item'
            ));

            const visibleThumbs = allThumbs.filter(thumb => {
                const title = (thumb.getAttribute('title') || '').trim();
                if (title.endsWith('_thum_img_thum.png')) return false;

                const cs = window.getComputedStyle(thumb);
                if (cs.display === 'none') return false;
                if (thumb.offsetWidth === 0 || thumb.offsetHeight === 0) return false;
                return true;
            });
            
            const sig = visibleThumbs
                .map(t => (t.getAttribute('title') || '').slice(0, 40))
                .join('|');

            if (visibleThumbs.length > 0 && sig === lastSig) {
                stableFrames++;
                if (stableFrames >= 2) break;
            } else {
                stableFrames = 0;
            }
            lastSig = sig;
        }

        try { enforceGalleryGridLayout(); } catch (_) {}
        try { scanAndSyncVideoBadges(); } catch (_) {}

        try {
            const charName = getCurrentCharacterName();
            if (charName) {
                gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1').forEach(thumb => {
                    const title = (thumb.getAttribute('title') || '').trim();
                    if (!title) return;
                    if (isVideoFile(title)) return;
                    if (title.endsWith('_thum_img_thum.png')) return;
                    if (_failedThumbs.has(title)) return;

                    const orig = resolveOriginalFileName(title);
                    if (!orig) return;
                    if (!/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(orig)) return;

                    const cacheKey = `${charName}:${orig}:imgthumb`;
                    const cachedUrl = _imgBlobUrlCache.get(cacheKey);
                    if (cachedUrl) {
                        thumb.dataset.gicImageReady = '1';
                        applyThumbnailBlobImmediately(thumb, cachedUrl);
                    }
                });
            }
        } catch (_) { /* ignore */ }

        await new Promise(r => requestAnimationFrame(r));
        setTimeout(() => {
            try { prefetchVisibleOriginalPreviews(); } catch (e) { /* ignore */ }
        }, 100);
    } finally {
        if (thumbContainer) {
            if (origVisibility) {
                thumbContainer.style.setProperty('visibility', origVisibility, 'important');
            } else {
                thumbContainer.style.removeProperty('visibility');
            }
        }
        gallery.classList.remove('gic-page-switching');
        _pageSwitchInProgress = false;
        _pageSwitchStartTime = 0;
    }
}

function applyGalleryLayout() {
    if (isApplyingLayout) return;
    if (_pageSwitchInProgress) return;

    if (window.__gicDragInProgress) {
        if (!window.__gicDragStartTime) {
            window.__gicDragStartTime = Date.now();
        } else if (Date.now() - window.__gicDragStartTime > 5000) {
            console.warn('[GIC] __gicDragInProgress が5秒以上継続 → 強制リセット');
            window.__gicDragInProgress = false;
            window.__gicDragStartTime = 0;
            document.body.classList.remove('gic-dragging');
        } else {
            return;
        }
    }

    if (Date.now() < (window.__gicNoLayoutUntil || 0)) return;
    isApplyingLayout = true;
    try {
        const previewsAll = getAllPreviews();
        if (previewsAll.length > 0) {
            const latest = previewsAll[previewsAll.length - 1];
            if (latest !== currentPreviewEl) {
                for (const el of previewsAll) {
                    if (el === latest) continue;
                    closePreviewElement(el);
                }
                currentPreviewEl = latest;
            }
            fitPreviewToViewport(latest);
            updatePromptOverlay(latest);   // ★ 追加
            return;
        }

        if (!isGalleryOpen()) {
            closeAllPreviews();
            return;
        }

        dedupeGalleryElements();
        applyGalleryWindowLayout();
        styleGalleryWindowCloseButton();

        try { enforceGalleryGridLayout(); } catch (e) { /* ignore */ }

        const _S_pager = window.S || ((px) => px);
        const _pagerH = _S_pager(GALLERY_PAGINATION_HEIGHT);
        document.querySelectorAll('.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage').forEach(el => {
            el.style.setProperty('height', _pagerH + 'px', 'important');
            el.style.setProperty('min-height', _pagerH + 'px', 'important');
            el.style.setProperty('max-height', _pagerH + 'px', 'important');
            el.style.setProperty('position', 'relative', 'important');
        });

        applyPageNumbers();

        try { scanAndSyncVideoBadges(); } catch (e) { /* ignore */ }

        const pager = document.querySelector('.gic-pagination-pager');
        if (pager) positionPager(pager);

        try { setupBulkDelete(); } catch (e) { /* ignore */ }
        restructureGalleryHeader();
        hideGalleryUploadMessage();

        currentPreviewEl = null;
    } finally {
        queueMicrotask(() => { isApplyingLayout = false; });
    }
}

function scheduleSTJEditorReopen() {
    // ★ STJEditor 保護フラグが立っている場合は、再オープンを完全にスキップ
    if (_gicPreserveStjEditor) {
        console.log('[GIC] 🛡️ STJEditor 保護中のため scheduleSTJEditorReopen を早期リターン');
        return;
    }
    if (_stjReopenScheduled) return;
    _stjReopenScheduled = true;

    const startTime = Date.now();
    const MAX_WAIT_MS = 5000;

    const tryOpen = () => {
        if (Date.now() - startTime > MAX_WAIT_MS) {
            console.warn('[GIC] ⚠️ STJEditor reopen timeout');
            _stjReopenScheduled = false;
            return;
        }

        if (!isGalleryOpen()) {
            setTimeout(tryOpen, 200);
            return;
        }

        if (!window.STJEditor?.open) {
            _stjReopenScheduled = false;
            return;
        }

        if (window.STJEditor?.isOpen?.()) {
            console.log('[GIC] ✅ STJEditor は既に開いています');
            _stjReopenScheduled = false;
            return;
        }

        try {
            window.STJEditor.open();
            console.log('[GIC] ✅ STJEditor を再オープンしました');
            _stjReopenScheduled = false;
        } catch (e) {
            console.warn('[GIC] STJEditor 再オープン失敗（リトライ）:', e);
            setTimeout(tryOpen, 200);
        }
    };

    setTimeout(tryOpen, 300);
}

function syncGalleryButtonVisibility() {
    const currentChar = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';
    ensureGenerationForTargetChar(currentChar, 'prepareGalleryForCharacter');
    const galleryOpen = isGalleryOpen();
    if (galleryOpen === lastGalleryStateForGic) return;
    const wasOpen = lastGalleryStateForGic === true;
    lastGalleryStateForGic = galleryOpen;
    if (_galleryOpenInFlight) clearGalleryOpenInFlight();
    if (galleryOpen) dedupeGalleryElements();
    const btn = document.getElementById(GALLERY_BUTTON_ID);
    if (btn) {
        if (galleryOpen) {
            btn.style.setProperty('display', 'none', 'important');
        } else {
            btn.style.removeProperty('display');
            requestAnimationFrame(() => {
                try { positionGalleryButton(); } catch (e) { /* ignore */ }
            });
            setTimeout(() => {
                try { positionGalleryButton(); } catch (e) { /* ignore */ }
            }, 50);
        }
    }
    if (galleryOpen) {
        applyGalleryLayout();
        const charName = getCurrentCharacterName();
        if (charName) {
            warmupImageMemoryCacheForChar(charName).catch(() => {});
        }
        setTimeout(() => {
            if (!isGalleryOpen()) return;
            setupGalleryVideoThumbs().catch(e => console.warn('[GIC] video thumbs setup error:', e));
            if (typeof scheduleDebouncedGalleryPreload === 'function') {
                scheduleDebouncedGalleryPreload(1300);
            } else {
                preloadGalleryImagesInBackground().catch(e => console.warn('[GIC] preload error:', e));
            }
        }, 100);
        // ★ STJEditor 保護フラグが立っている場合は、再オープンをスキップ
        if (!_gicPreserveStjEditor) {
            if (warmupState !== 'running') {
                scheduleSTJEditorReopen();
            }
        } else {
            console.log('[GIC] 🛡️ STJEditor 保護中のため scheduleSTJEditorReopen をスキップ');
        }
    } else {
        if (typeof _preloadDebounceTimer !== 'undefined' && _preloadDebounceTimer) {
            clearTimeout(_preloadDebounceTimer);
            _preloadDebounceTimer = null;
        }
        const previewsAll = getAllPreviews();
        if (previewsAll.length > 0) return;
        resetGalleryHeightCache();
        closeAllPreviews();
        // ★ STJEditor 保護フラグが立っている場合は、JSONツリーを閉じない
        if (!_gicPreserveStjEditor) {
            if (wasOpen && window.STJEditor?.isOpen?.()) {
                try { window.STJEditor.close({ fromGallery: true, force: true }); } catch (e) { /* ignore */ }
            }
        } else {
            console.log('[GIC] 🛡️ STJEditor 保護中のため close をスキップ (syncGallery)');
        }
    }
}

function setupGalleryObserverForGic() {
    if (window.__gicGalleryObserverInstalled) return;
    window.__gicGalleryObserverInstalled = true;

    const runSync = createDebouncedTask(() => {
        if (isApplyingLayout) return;
        isApplyingLayout = true;
        try {
            if (typeof isPageSwitchStale === 'function' && isPageSwitchStale()) {
                forceResetPageSwitch('observer stale pageSwitch');
            }
            const open = isGalleryOpen();
            if (open) {
                applyGalleryWindowLayout();
                styleGalleryWindowCloseButton();
                hideGalleryUploadMessage();
                applyPageNumbers();
                applyGalleryLayout();
                updateBulkDeleteButton();
                restructureGalleryHeader();
                syncGalleryButtonVisibility();
            } else {
                closeAllPreviews();
                syncGalleryButtonVisibility();
            }
        } finally {
            isApplyingLayout = false;
        }
    }, 200);

    // #gallery が存在する間は #gallery 内のみを監視し、未生成時のみ body の直下/追加を監視
    const attachTarget = () => {
        const g = document.getElementById('gallery');
        observer.disconnect();
        if (g) {
            observer.observe(g, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['style', 'class', 'title'],
            });
        } else {
            observer.observe(document.body, {
                childList: true,
                subtree: false,
            });
        }
    };

    const observer = new MutationObserver((mutations) => {
        if (!document.getElementById('gallery')) {
            const addedGallery = mutations.some(m =>
                [...m.addedNodes].some(n => n.nodeType === 1 && (n.id === 'gallery' || n.querySelector?.('#gallery')))
            );
            if (addedGallery) attachTarget();
        }
        runSync();
    });

    attachTarget();
    window.__gicGalleryMutationObserver = observer;

    if (!window.__gicGalleryObserverFallbackTimer) {
        window.__gicGalleryObserverFallbackTimer = setInterval(() => {
            const g = document.getElementById('gallery');
            if (!g && observer) attachTarget();
            if (isGalleryOpen() || _pageSwitchInProgress) runSync();
        }, 3000);
    }
}

function openGalleryFromGic(force = false) {
    if (isGalleryOpen()) { clearGalleryOpenInFlight(); return true; }

    // ★ force=true の場合は in-flight ガードを無視して強制オープン
    if (!force && isGalleryOpenInFlight()) {
        console.log('[GIC] openGalleryFromGic: in-flight 中のためスキップ');
        return false;
    }
    if (force) clearGalleryOpenInFlight();
    markGalleryOpenInFlight();

    const afterOpen = () => {
        // ★ 開いた直後に UI を即座に同期（ポーリングの 150ms を待たない）
        setTimeout(() => {
            dedupeGalleryElements();
            syncGalleryButtonVisibility();
            applyGalleryLayout();
            // 表示中サムネイルの元画像を裏で先読みし、クリック時の待ちをなくす
            setTimeout(() => {
                try { prefetchVisibleOriginalPreviews(); } catch (e) { /* ignore */ }
            }, 200);
        }, 50);
    };

    try {
        const ctx = getContext();
        if (ctx && typeof ctx.openGallery === 'function') {
            ctx.openGallery();
            console.log('[GIC] ギャラリーを開きました (ctx.openGallery)');
            afterOpen();
            return true;
        }
    } catch (e) { /* ignore */ }

    const directSelectors = ['#gallery_button', '#gallery-button', '#open-gallery-button', '.gallery-button', '.open-gallery'];
    for (const sel of directSelectors) {
        const el = document.querySelector(sel);
        if (el && typeof el.click === 'function') {
            el.click();
            afterOpen();
            return true;
        }
    }

    const menu = document.querySelector('#extensionsMenu');
    if (menu) {
        const items = menu.querySelectorAll('a, button, .list-group-item, [role="menuitem"]');
        for (const item of items) {
            const text = (item.textContent || '').trim().toLowerCase();
            if (text === 'gallery' || text === 'ギャラリー' || text.includes('gallery') || text.includes('ギャラリー')) {
                item.click();
                afterOpen();
                return true;
            }
        }
    }

    const allClickable = document.querySelectorAll('button, a');
    for (const el of allClickable) {
        const text = (el.textContent || '').trim().toLowerCase();
        if (text === 'gallery' || text === 'ギャラリー') {
            el.click();
            afterOpen();
            return true;
        }
    }

    clearGalleryOpenInFlight();
    return false;
}

// ============================================================
// 4. ギャラリー破棄時と監視・タイマーの軽量化
// ============================================================
function hideGalleryAttachmentsImmediately(reason = '') {
    if (reason) console.log(`[GIC] 🚪 付属UIを即座に非表示 (${reason})`);
    const g = document.getElementById('gallery');
    if (g) {
        // 閉じたギャラリー内のキャッシュ画像Blobを保持しない。
        // 非表示DOMにデコード済み画像が残り、開閉のたびにメモリが増えるのを防ぐ。
        releaseGalleryThumbMedia(g, { keepCachedMap: false });
        g.style.setProperty('display', 'none', 'important');
        g.style.setProperty('visibility', 'hidden', 'important');

        // 非表示のまま保持された nanogallery2 DOM と img/video の Blob 参照を破棄する。
        // すぐ再オープンされた場合は isGalleryOpen() が true になるため中止する。
        setTimeout(() => {
            try {
                if (!g.isConnected) return;
                if (isGalleryOpen()) return;
                g.querySelectorAll('img, video, source').forEach((media) => {
                    const src = media.currentSrc || media.getAttribute('src') || '';
                    if (src.startsWith('blob:')) revokeTrackedBlobUrl(src, 0);
                    media.removeAttribute('src');
                    media.removeAttribute('srcset');
                });
                g.querySelectorAll('.nGY2Gallery, .nGY2GalleryTop, .nGY2GalleryBottom, .nGY2GThumbnails, .gic-pagination-pager')
                    .forEach((el) => {
                        try {
                            // nanogallery2 は jQuery でリスナーを登録するため、
                            // ネイティブ remove() ではなく jQuery.remove() を使う。
                            if (window.jQuery) window.jQuery(el).remove();
                            else el.remove();
                        } catch (e) { /* ignore */ }
                    });
                g.dataset.gicDomDisposed = '1';
            } catch (e) { /* ignore */ }
        }, 1500);
    }
    window.__gicPendingPreview = null;
    if (typeof _lastHoverThumb !== 'undefined') _lastHoverThumb = null;
    const pager = document.querySelector('.gic-pagination-pager');
    if (pager) { pager.remove(); _lastPagerSignature = ''; }

    const previews = getAllPreviews();
    for (const el of previews) {
        el.querySelectorAll('img, video').forEach(media => {
            const src = media.getAttribute('src') || '';
            if (src.startsWith('blob:')) revokeTrackedBlobUrl(src, 500);
            media.removeAttribute('src');
        });
        try { el.remove(); } catch (e) { /* ignore */ }
    }
    currentPreviewEl = null;
    hideStatusMessage();

    if (_bulkDeleteMode) {
        document.body.classList.remove('gic-bulk-delete-mode');
        _bulkDeleteMode = false;
    }
    pruneStaleBulkSelections();
    _bulkDeleteSelected.clear();

    const floatingBtn = document.getElementById('gic-floating-bulk-exit');
    if (floatingBtn) floatingBtn.remove();

    for (const sel of GALLERY_WINDOW_SELECTORS) {
        const elements = document.querySelectorAll(sel);
        for (const el of elements) {
            if (galleryBaseHeightCache.has(el)) galleryBaseHeightCache.delete(el);
            if (galleryBaseWidthCache.has(el)) galleryBaseWidthCache.delete(el);
        }
    }
    _paginationSnapshot = { count: -1, since: 0, stable: false };
    _paginationWindowStart = 0;
    _paginationWindowManual = false;
    _galleryTotalPagesCache = 0;

    if (!_gicPreserveStjEditor) {
        if (window.STJEditor?.isOpen?.()) {
            try { window.STJEditor.close({ fromGallery: true, force: true }); } catch (e) { /* ignore */ }
        }
    }
    lastGalleryStateForGic = null;
    _galleryOpenCache = { value: false, timestamp: 0 };
}

function installGalleryCloseInterceptor() {
    if (window.__gicCloseInterceptorInstalled) return;
    window.__gicCloseInterceptorInstalled = true;

    const isInsideGallery = (el) => {
        const gallery = document.getElementById('gallery');
        return gallery && el && gallery.contains(el);
    };

    const handleClose = (e) => {
        const target = e.target;
        if (!target || !target.closest) return;
        const closeBtn = target.closest('.dragClose');
        if (!closeBtn) return;
        if (!isInsideGallery(closeBtn)) return;
        if (closeBtn.closest('.galleryImageDraggable')) return;
        hideGalleryAttachmentsImmediately('close button click');
    };

    document.addEventListener('click', handleClose, true);
    document.addEventListener('pointerdown', handleClose, true);

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const gallery = document.getElementById('gallery');
        if (!gallery) return;
        const style = window.getComputedStyle(gallery);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        hideGalleryAttachmentsImmediately('Escape key');
    }, true);

    console.log('[GIC] 🚪 ギャラリー閉じるインターセプタを設置しました');
}

function closeGalleryProgrammatically() {
    hideGalleryAttachmentsImmediately('closeGalleryProgrammatically');

    // ★ Escape キーは送信しない。
    //    ST本体は Escape で開いているドロワーをすべて閉じるため、
    //    ロアブックやキャラ管理など他のドロワーまで巻き込んで閉じてしまう。
    //    代わりにギャラリー専用の閉じるボタンをクリックする。
    let closed = false;
    try {
        const g = document.getElementById('gallery');
        if (g) {
            const btn = g.querySelector(':scope > .dragClose')
                     || g.querySelector(':scope > .panelControlBar .dragClose');
            if (btn) {
                btn.click();
                closed = true;
            }
        }
        clearGalleryOpenInFlight();
    } catch (e) { /* ignore */ }

    return closed;
}

async function preloadGalleryImages(timeoutMs = GALLERY_WARMUP_PRELOAD_TIMEOUT_MS) {
    const galleryEl = document.getElementById('gallery');
    if (!galleryEl) return 0;

    const urls = new Set();
    const collectUrls = () => {
        galleryEl.querySelectorAll('img').forEach(img => {
            if (img.src && img.src.startsWith('http')) urls.add(img.src);
            if (img.dataset && img.dataset.src) urls.add(img.dataset.src);
        });
    };
    collectUrls();

    if (urls.size === 0) {
        for (let i = 0; i < 5 && urls.size === 0; i++) {
            await wait(300);
            collectUrls();
        }
    }
    if (urls.size === 0) return 0;

    let loaded = 0;
    const promises = [...urls].map(url => new Promise(resolve => {
        const img = new Image();
        const timer = setTimeout(() => resolve(), timeoutMs);
        img.onload = () => { clearTimeout(timer); loaded++; resolve(); };
        img.onerror = () => { clearTimeout(timer); resolve(); };
        img.src = url;
    }));
    await Promise.race([Promise.all(promises), wait(timeoutMs)]);
    return loaded;
}

async function warmUpGallery() {
    const currentChar = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';
    ensureGenerationForTargetChar(currentChar, 'prepareGalleryForCharacter');
    if (warmupState !== 'idle') return;
    if (isGalleryOpen()) { warmupState = 'done'; return; }
    warmupState = 'running';

    // ★ 強化版 hideStyle: ギャラリーを完全に不可視化
    const hideStyle = document.createElement('style');
    hideStyle.id = 'gic-gallery-warmup-hide';
    hideStyle.textContent = `
        #gallery, #gallery *,
        .nGY2Gallery, .nGY2Gallery *,
        .nGY2GalleryTop, .nGY2GalleryBottom,
        [forchar="gallery"] {
            visibility: hidden !important;
            opacity: 0 !important;
            pointer-events: none !important;
        }
    `;
    document.head.appendChild(hideStyle);

    // ★ 開いた瞬間から display: none を強制し続ける（DOM 構築は走る／画面には出ない）
    const forceHideGallery = () => {
        // ★ aborted なら何もしない（ユーザーが中断した）
        if (warmupState === 'aborted') return;
        // ★ ユーザー明示オープン中なら何もしない（開いたギャラリーを閉じない）
        if (typeof window.__gicIsUserOpened === 'function' && window.__gicIsUserOpened() === true) {
            return;
        }
        const g = document.getElementById('gallery');
        if (g) {
            g.style.setProperty('display', 'none', 'important');
            g.style.setProperty('visibility', 'hidden', 'important');
        }
    };
    const hideInterval = setInterval(forceHideGallery, 50);

    // ★ 完了処理を 1 箇所に集約（aborted / error / success で共通）
    const finalize = (nextState) => {
        warmupState = nextState;
        // ★ aborted / user-opened 時は hide しない
        const skipHide = (nextState === 'aborted')
            || (typeof window.__gicIsUserOpened === 'function' && window.__gicIsUserOpened() === true);
        if (!skipHide) forceHideGallery();
        clearInterval(hideInterval);
        setTimeout(() => {
            try { hideStyle.remove(); } catch (e) { /* ignore */ }
            if (!skipHide) forceHideGallery();
            hideGalleryUploadMessage();
        }, 300);
    };

    try {
        if (!openGalleryFromGic()) {
            console.log('[GIC] warmUpGallery: openGalleryFromGic 失敗 → 中止');
            finalize('idle');
            return;
        }

        let galleryEl = null;
        for (let round = 0; round < 3 && !galleryEl; round++) {
            if (warmupState === 'aborted') { finalize('aborted'); return; }
            const start = Date.now();
            while (Date.now() - start < 8000) {
                if (warmupState === 'aborted') { finalize('aborted'); return; }
                galleryEl = document.getElementById('gallery');
                if (galleryEl) break;
                await wait(200);
            }
            if (galleryEl) break;
            // 見つからない場合は閉じて再試行
            closeGalleryProgrammatically();
            await wait(700);
            clearGalleryOpenInFlight();
            _galleryOpenCache = { value: false, timestamp: 0 };
            lastGalleryStateForGic = null;
            openGalleryFromGic();
            await wait(1500);
        }

        if (!galleryEl) {
            console.log('[GIC] warmUpGallery: gallery DOM 出現せず → 中止');
            finalize('idle');
            return;
        }

        // コンテンツ出現待ち（最大 5 秒に短縮）
        const contentStart = Date.now();
        while (Date.now() - contentStart < 5000) {
            if (warmupState === 'aborted') { finalize('aborted'); return; }
            const ng2 = galleryEl.querySelector('.nGY2Gallery');
            const thumbs = galleryEl.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1');
            if (ng2 || thumbs.length > 0) break;
            await wait(200);
        }

        // 画像プリロード（最大 5 秒に短縮）
        await preloadGalleryImages(5000);
        if (warmupState === 'aborted') { finalize('aborted'); return; }

        // レイアウト計算が走るよう 500ms 待つ（旧 3000ms から短縮）
        await wait(500);

        // ★ 確実に閉じる: 3 段階
        forceHideGallery();
        closeGalleryProgrammatically();
        await wait(150);
        forceHideGallery();
        closeGalleryProgrammatically();
        await wait(150);
        forceHideGallery();

        finalize('done');
        console.log('[GIC] ✅ warmUpGallery 完了（ギャラリー非表示を維持）');
    } catch (e) {
        console.warn('[GIC] warmUpGallery 例外:', e);
        finalize('idle');
    }
}

const STATUS_MESSAGE_ID = 'gic-status-message';
const STATUS_MESSAGE_STYLE_ID = 'gic-status-message-style';
let _statusMessageHideTimer = null;

function ensureStatusMessageStyle() {
    if (document.getElementById(STATUS_MESSAGE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STATUS_MESSAGE_STYLE_ID;
    style.textContent = `
        #${STATUS_MESSAGE_ID} {
            position: fixed; padding: 8px 16px;
            background-color: rgba(20, 20, 20, 0.92); color: #ffffff;
            font-size: 13px; font-weight: bold; font-family: sans-serif;
            border: 1px solid #666; border-radius: 6px; z-index: 15001;
            pointer-events: none; opacity: 0; transition: opacity 0.3s ease;
            box-shadow: 0 4px 20px rgba(0,0,0,0.7);
            text-align: center; white-space: nowrap;
            left: -9999px; top: -9999px;
        }
        #${STATUS_MESSAGE_ID}.gic-visible { opacity: 1; }
    `;
    document.head.appendChild(style);
}

function getStatusMessageEl() {
    ensureStatusMessageStyle();
    let el = document.getElementById(STATUS_MESSAGE_ID);
    if (!el) {
        el = document.createElement('div');
        el.id = STATUS_MESSAGE_ID;
        document.body.appendChild(el);
    }
    return el;
}

// ============================================================
// 「読み込み完了」等のステータスメッセージを 🎨 の左側に配置。
//
// 🎨 が display:none 等で rect が全 0 の時は inline left/top を読む。
// inline が未設定 (-9999px 等) の時は位置更新をスキップし、
// 次のポーリングで再試行する。
// ============================================================
function positionStatusMessage() {
    const el = document.getElementById(STATUS_MESSAGE_ID);
    if (!el) return;
    if (!el.classList.contains('gic-visible')) return;

    const btn = document.getElementById(GALLERY_BUTTON_ID);
    if (!btn) return;

    let btnLeft, btnTop, btnW, btnH;

    // ① 可視時
    const bRect = btn.getBoundingClientRect();
    if (bRect.width > 0 && bRect.height > 0 &&
        bRect.left > 0 && bRect.top > 0) {
        btnLeft = bRect.left;
        btnTop  = bRect.top;
        btnW    = bRect.width;
        btnH    = bRect.height;
    } else {
        // ② inline 値
        const inlineLeft = parseFloat(btn.style.getPropertyValue('left'));
        const inlineTop  = parseFloat(btn.style.getPropertyValue('top'));
        if (!Number.isFinite(inlineLeft) || !Number.isFinite(inlineTop) ||
            inlineLeft <= 0 || inlineTop <= 0) {
            // 🎨 位置未確定 → 次回に期待
            return;
        }
        btnLeft = inlineLeft;
        btnTop  = inlineTop;
        btnW    = btn.offsetWidth  || 50;
        btnH    = btn.offsetHeight || 50;
    }

    const margin = 8;
    const elW = el.offsetWidth  || 200;
    const elH = el.offsetHeight || 36;
    let left = btnLeft - elW - margin;
    let top  = btnTop + (btnH - elH) / 2;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (left < margin) left = margin;
    if (left + elW > vw - margin) left = vw - margin - elW;
    if (top < margin) top = margin;
    if (top + elH > vh - margin) top = vh - margin - elH;

    el.style.setProperty('position', 'fixed', 'important');
    el.style.setProperty('left', Math.round(left) + 'px', 'important');
    el.style.setProperty('top', Math.round(top) + 'px', 'important');
    el.style.setProperty('right', 'auto', 'important');
    el.style.setProperty('bottom', 'auto', 'important');
    el.style.setProperty('transform', 'none', 'important');
}

function showStatusMessage(text, autoHideMs = 0) {
    if (_statusMessageHideTimer) { clearTimeout(_statusMessageHideTimer); _statusMessageHideTimer = null; }
    const el = getStatusMessageEl();
    el.textContent = text;
    void el.offsetWidth;
    el.classList.add('gic-visible');
    positionStatusMessage();
    requestAnimationFrame(positionStatusMessage);
    if (autoHideMs > 0) {
        _statusMessageHideTimer = setTimeout(() => {
            el.classList.remove('gic-visible');
            _statusMessageHideTimer = null;
        }, autoHideMs);
    }
}

function hideStatusMessage() {
    if (_statusMessageHideTimer) { clearTimeout(_statusMessageHideTimer); _statusMessageHideTimer = null; }
    const el = document.getElementById(STATUS_MESSAGE_ID);
    if (el) el.classList.remove('gic-visible');
}

let _galleryPreloadState = 'idle';
let _galleryPreparedFor = null;
let _galleryPrepareRetries = 0;

function setGalleryButtonLoading(loading) {
    const btn = document.getElementById(GALLERY_BUTTON_ID);
    if (!btn) return;
    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;
    if (loading) {
        btn.classList.add('gic-gallery-loading');
        btn.dataset.loading = '1';
        btn.disabled = true;
        btn.style.setProperty('opacity', '0.35', 'important');
        btn.style.setProperty('pointer-events', 'none', 'important');
        btn.title = _t('gic.title.gallery_loading_click', 'ギャラリーを読み込み中です…');
    } else {
        btn.classList.remove('gic-gallery-loading');
        delete btn.dataset.loading;
        btn.disabled = false;
        btn.style.setProperty('opacity', '1', 'important');
        btn.style.setProperty('pointer-events', 'auto', 'important');
        btn.title = _t('gic.title.gallery_open', 'SillyTavern公式ギャラリーを開く');
    }
}

async function prepareGalleryForCharacter() {
    const currentChar = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';
    ensureGenerationForTargetChar(currentChar, 'prepareGalleryForCharacter');
    
    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;

    if (_galleryPreloadState === 'loading') return;
    if (_galleryPreloadState !== 'ready') {
        setGalleryButtonLoading(true);
        showStatusMessage(_t('gic.status.gallery_loading', 'ギャラリーを読み込み中です…'), 0);
    }

    let charName = getCurrentCharacterName();
    _galleryPrepareRetries = 0;
    while (!charName && _galleryPrepareRetries < GALLERY_PREPARE_MAX_RETRIES) {
        _galleryPrepareRetries++;
        await wait(GALLERY_PREPARE_RETRY_INTERVAL_MS);
        charName = getCurrentCharacterName();
    }

    if (!charName) {
        hideStatusMessage();
        _galleryPreloadState = 'idle';
        // キャラ未選択で半透明のまま固まらないよう、通常表示へ戻す
        setGalleryButtonLoading(false);
        return;
    }

    if (_galleryPreparedFor === charName && _galleryPreloadState === 'ready') {
        setGalleryButtonLoading(false);
        hideStatusMessage();
        return;
    }

    _galleryPreloadState = 'loading';
    try {
        // 既存ウォームアップが running のまま残っていても、10秒で強制解除する
        const waitStart = Date.now();
        while (warmupState === 'running' && Date.now() - waitStart < 10000) {
            await wait(100);
        }
        if (warmupState === 'running') {
            warmupState = 'aborted';
            clearGalleryOpenInFlight();
            console.warn('[GIC] 既存ウォームアップが10秒応答なし → 強制解除');
        }
        warmupState = 'idle';

        // warmUpGallery 自体が返らない場合の最終ガード
        const completed = await Promise.race([
            warmUpGallery().then(() => true),
            wait(12000).then(() => false),
        ]);
        if (!completed) {
            warmupState = 'aborted';
            clearGalleryOpenInFlight();
            _galleryPreloadState = 'idle';
            showStatusMessage(_t('gic.status.gallery_ready', 'ギャラリーを直接開けます'), 2000);
            setGalleryButtonLoading(false);
            console.warn('[GIC] ウォームアップが12秒で完了しないため通常表示へ戻します');
            return;
        }

        clearGalleryOpenInFlight();
        _galleryPreparedFor = charName;
        _galleryPreloadState = 'ready';
        showStatusMessage(_t('gic.status.gallery_ready', '読み込み完了'), 1500);
        setGalleryButtonLoading(false);
    } catch (e) {
        _galleryPreloadState = 'idle';
        showStatusMessage(_t('gic.status.gallery_load_failed', '読み込みに失敗しました'), 2000);
        setGalleryButtonLoading(false);
    }
}

function createGalleryButton() {
    const existing = document.getElementById(GALLERY_BUTTON_ID);
    if (existing) existing.remove();

    const btn = document.createElement('button');
    btn.id = GALLERY_BUTTON_ID;
    btn.type = 'button';
    btn.title = (window.ExpI18n?.t('gic.title.gallery_open', 'SillyTavern公式ギャラリーを開く'))
        ?? 'SillyTavern公式ギャラリーを開く';
    btn.textContent = '🎨';

    Object.assign(btn.style, {
        position: 'fixed', left: '-9999px', top: '-9999px', zIndex: '15000',
        width: '50px', height: '50px', padding: '0', margin: '0',
        boxSizing: 'border-box', fontSize: '26px', lineHeight: '1',
        color: '#ffffff', backgroundColor: '#444',
        border: '1px solid #666', borderRadius: '4px',
        cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
        opacity: '0.12', transition: 'opacity 0.15s ease, background-color 0.15s ease',
        userSelect: 'none', outline: 'none', whiteSpace: 'nowrap',
        pointerEvents: 'auto', touchAction: 'manipulation',
    });

    btn.classList.add('gic-gallery-loading');
    btn.disabled = true;

    btn.addEventListener('mouseenter', () => { btn.style.opacity = '1'; btn.style.backgroundColor = '#666'; });
    btn.addEventListener('mouseleave', () => {
        const loading = btn.classList.contains('gic-gallery-loading');
        btn.style.opacity = loading ? '0.35' : '1';
        btn.style.backgroundColor = '#444';
    });

    let flashTimer = null;
    const flashBlue = () => {
        if (flashTimer) clearTimeout(flashTimer);
        btn.style.backgroundColor = '#0a84ff';
        btn.style.opacity = '1';
        flashTimer = setTimeout(() => {
            const hovering = btn.matches(':hover');
            btn.style.backgroundColor = hovering ? '#666' : '#444';
            btn.style.opacity = hovering ? '1' : (btn.classList.contains('gic-gallery-loading') ? '0.35' : '1');
            flashTimer = null;
        }, 250);
    };

    let lastActionTime = 0;
    const triggerAction = () => {
        const now = Date.now();
        if (now - lastActionTime < 200) return;
        lastActionTime = now;

        // ★ ウォームアップ中なら即座に中断
        //   （warmUpGallery の forceHideGallery ループを止める）
        if (warmupState === 'running') {
            warmupState = 'aborted';
            clearGalleryOpenInFlight();
            const hs = document.getElementById('gic-gallery-warmup-hide');
            if (hs) hs.remove();
            console.log('[GIC] warmup を中断してギャラリーを開きます');
        }

        // ★ ユーザー明示オープンを最優先でマーク
        //   （auto-close guard 対策。disabled 中でも必ず呼ぶ）
        if (typeof window.__gicMarkUserOpened === 'function') {
            window.__gicMarkUserOpened();
        }

        // ★ ローディング状態を強制解除
        btn.classList.remove('gic-gallery-loading');
        delete btn.dataset.loading;
        btn.disabled = false;

        // ★ in-flight ガードをクリアして強制オープン
        clearGalleryOpenInFlight();

        flashBlue();
        openGalleryFromGic(true);
    };

    btn.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); triggerAction(); }, true);
    btn.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); triggerAction(); }, true);

    document.body.appendChild(btn);
    requestAnimationFrame(positionGalleryButton);
    syncGalleryButtonVisibility();

    // ウォームアップが停止しても半透明のまま残らないためのUIタイムアウト
    setTimeout(() => {
        if (!btn.isConnected) return;
        if (!btn.classList.contains('gic-gallery-loading')) return;
        if (warmupState === 'running') warmupState = 'aborted';
        if (_galleryPreloadState === 'loading') _galleryPreloadState = 'idle';
        clearGalleryOpenInFlight();
        setGalleryButtonLoading(false);
        hideStatusMessage();
        console.warn('[GIC] ギャラリーボタンの読み込み表示を10秒で解除しました');
    }, 10000);
}

// ============================================================
// ★ パスからファイル名（ベース名）を抽出
//   "/user/images/char/foo%20bar.png?v=1" → "foo bar.png"
// ============================================================
function extractBasename(path) {
    if (typeof path !== 'string') return '';
    const clean = path.split('?')[0].split('#')[0];
    const base = clean.split('/').pop();
    try { return decodeURIComponent(base); } catch (e) { return base; }
}

// ★ 自動登録の対象外とする特殊キー
//   default / thumbnail は JSON 編集画面の特殊セルで管理されるため、
//   キーワードセルの登録解除対象からは除外する。
const UNREGISTER_EXCLUDED_KEYS = new Set(['default', 'thumbnail']);

// ============================================================
// ★ 画像登録解除ボタン
// ============================================================
function createUnregisterButton() {
    let btn = document.getElementById(UNREGISTER_BUTTON_ID);
    if (btn) return btn;

    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;

    btn = document.createElement('button');
    btn.id = UNREGISTER_BUTTON_ID;
    btn.type = 'button';
    btn.textContent = _t('gic.button.unregister', '解除');
    btn.title = _t('gic.title.unregister', '現在表示中の画像をセルから登録解除する');
    btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (btn.disabled) return;

        btn.disabled = true;
        try {
            const ok = await unregisterCurrentImage();
            if (ok) {
                showBottomToast(_t('gic.toast.unregistered', '画像の登録が解除されました'));
            } else {
                showBottomToast(_t('gic.toast.unregister_failed', '登録解除に失敗しました'), { type: 'error' });
            }
        } catch (err) {
            console.warn('[GIC] 登録解除エラー:', err);
            showBottomToast(_t('gic.toast.unregister_failed', '登録解除に失敗しました'), { type: 'error' });
        } finally {
            btn.disabled = false;
        }
    });

    document.body.appendChild(btn);
    return btn;
}

// ============================================================
// ★ 画像削除確認ダイアログ
//   Promise<boolean> を返す。「はい」→ true、「いいえ」/外側クリック/Esc → false。
// ============================================================
function showDeleteConfirmDialog(fileName) {
    return new Promise((resolve) => {
        const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;

        const existing = document.getElementById(DELETE_CONFIRM_DIALOG_ID);
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = DELETE_CONFIRM_DIALOG_ID;
        Object.assign(overlay.style, {
            position: 'fixed', top: '0', left: '0', right: '0', bottom: '0',
            background: 'rgba(0, 0, 0, 0.75)', zIndex: '2147483647',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '20px', boxSizing: 'border-box',
        });

        const box = document.createElement('div');
        Object.assign(box.style, {
            background: '#1a202c', border: '3px solid #e53e3e', borderRadius: '12px',
            padding: '32px 40px', maxWidth: '600px', minWidth: '420px',
            boxShadow: '0 20px 60px rgba(0, 0, 0, 0.9), 0 0 0 2px rgba(229, 62, 62, 0.4)',
            textAlign: 'center',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
            color: '#e2e8f0', boxSizing: 'border-box',
        });

        const title = document.createElement('div');
        title.textContent = _t('gic.dialog.delete.title',
            '画像登録が解除され画像ファイル自体も削除されます');
        Object.assign(title.style, {
            fontSize: '20px', fontWeight: 'bold', color: '#fc8181',
            marginBottom: '16px', lineHeight: '1.4',
        });
        box.appendChild(title);

        const subtitle = document.createElement('div');
        subtitle.textContent = _t('gic.dialog.delete.subtitle', '本当に削除しますか？');
        Object.assign(subtitle.style, {
            fontSize: '26px', fontWeight: 'bold', color: '#ffffff', marginBottom: '20px',
        });
        box.appendChild(subtitle);

        const fileEl = document.createElement('div');
        fileEl.textContent = fileName || '';
        Object.assign(fileEl.style, {
            fontSize: '13px', fontFamily: 'monospace', color: '#a0aec0',
            background: '#0d1117', padding: '8px 12px', borderRadius: '4px',
            marginBottom: '24px', wordBreak: 'break-all', border: '1px solid #4a5568',
        });
        box.appendChild(fileEl);

        const buttonRow = document.createElement('div');
        Object.assign(buttonRow.style, {
            display: 'flex', gap: '16px', justifyContent: 'center',
        });

        const yesBtn = document.createElement('button');
        yesBtn.type = 'button';
        yesBtn.textContent = _t('gic.dialog.delete.yes', 'はい');
        Object.assign(yesBtn.style, {
            padding: '14px 40px', background: '#e53e3e', color: '#ffffff',
            border: '2px solid #fc8181', borderRadius: '6px',
            fontSize: '18px', fontWeight: 'bold', cursor: 'pointer',
            minWidth: '120px', fontFamily: 'inherit',
        });
        yesBtn.addEventListener('mouseenter', () => { yesBtn.style.background = '#c53030'; });
        yesBtn.addEventListener('mouseleave', () => { yesBtn.style.background = '#e53e3e'; });

        const noBtn = document.createElement('button');
        noBtn.type = 'button';
        noBtn.textContent = _t('gic.dialog.delete.no', 'いいえ');
        Object.assign(noBtn.style, {
            padding: '14px 40px', background: '#4a5568', color: '#ffffff',
            border: '2px solid #718096', borderRadius: '6px',
            fontSize: '18px', fontWeight: 'bold', cursor: 'pointer',
            minWidth: '120px', fontFamily: 'inherit',
        });
        noBtn.addEventListener('mouseenter', () => { noBtn.style.background = '#2d3748'; });
        noBtn.addEventListener('mouseleave', () => { noBtn.style.background = '#4a5568'; });

        buttonRow.appendChild(yesBtn);
        buttonRow.appendChild(noBtn);
        box.appendChild(buttonRow);
        overlay.appendChild(box);

        let _settled = false;
        const cleanup = (result) => {
            if (_settled) return;
            _settled = true;
            document.removeEventListener('keydown', onKey, true);
            try { overlay.remove(); } catch (e) { /* ignore */ }
            setTimeout(() => {
                try {
                    if (document.activeElement && overlay.contains(document.activeElement)) {
                        document.body.focus();
                    }
                } catch (e) { /* ignore */ }
            }, 0);
            resolve(result);
        };

        function onKey(e) {
            if (e.key === 'Escape') {
                e.preventDefault(); e.stopImmediatePropagation(); cleanup(false);
            } else if (e.key === 'Enter') {
                e.preventDefault(); e.stopImmediatePropagation(); cleanup(true);
            }
        }

        yesBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); cleanup(true); });
        noBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); cleanup(false); });
        overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });

        document.addEventListener('keydown', onKey, true);
        document.body.appendChild(overlay);

        setTimeout(() => { try { noBtn.focus(); } catch (e) { /* ignore */ } }, 50);
    });
}

// ============================================================
// ★ 現在表示中の画像をローカルディスクから削除 + 登録解除
// ============================================================
async function deleteCurrentImage() {
    if (!_currentRegisteredKeywords) {
        console.warn('[GIC] 画像削除: 対象画像が登録されていません');
        return false;
    }
    const { charName, fileName } = _currentRegisteredKeywords;
    if (!charName || !fileName) return false;

    // 確認ダイアログ
    const confirmed = await showDeleteConfirmDialog(fileName);
    if (!confirmed) {
        console.log('[GIC] 画像削除: キャンセルされました');
        return false;
    }

    console.log(`[GIC] 画像削除開始: ${charName}/${fileName}`);

    // ── 1) ローカルディスクから削除 ──
    let deleted = false;
    try {
        const path = `user/images/${charName}/${fileName}`;
        const result = await tryDeleteImage(path);
        deleted = result.ok === true;
        if (deleted) {
            console.log(`[GIC] ✅ ファイル削除成功: ${result.usedPath || path}`);
        } else {
            console.warn(`[GIC] ⚠️ ファイル削除失敗: ${path}`);
        }
    } catch (e) {
        console.warn('[GIC] ファイル削除エラー:', e);
    }

    if (!deleted) {
        showBottomToast('画像の削除に失敗しました', { type: 'error' });
        return false;
    }

    // ── 2) キャッシュ無効化 ──
    try {
        _thumbExistCache.delete(`/user/images/${charName}/${fileName}`);
        _imgBlobUrlCache.delete(`${charName}:${fileName}`);
        _imgBlobUrlCache.delete(`${charName}:${fileName}:imgthumb`);
        _imgThumbKnown.delete(`${charName}:${fileName}`);
        _failedThumbs.delete(fileName);
    } catch (e) { /* ignore */ }

    // ── 3) 登録解除（image_display_extension から削除） ──
    try {
        await unregisterCurrentImage();
    } catch (e) {
        console.warn('[GIC] 登録解除エラー:', e);
    }

    // ── 4) lastGeneratedImageUrl が削除対象と一致すればクリア ──
    if (lastGeneratedImageUrl) {
        try {
            const urlBase = extractBasename(lastGeneratedImageUrl);
            if (urlBase === fileName) {
                lastGeneratedImageUrl = null;
                savePersistedState();
            }
        } catch (e) { /* ignore */ }
    }

    // ── 5) 完了通知 ──
    showBottomToast('画像が削除されました');
    console.log(`[GIC] ✅ 画像削除完了: ${charName}/${fileName}`);
    return true;
}

// ============================================================
// ★ 画像削除ボタン
// ============================================================
function createDeleteImageButton() {
    let btn = document.getElementById(DELETE_IMAGE_BUTTON_ID);
    if (btn) return btn;

    const _t = (k, fb) => window.ExpI18n?.t(k, fb) ?? fb;

    btn = document.createElement('button');
    btn.id = DELETE_IMAGE_BUTTON_ID;
    btn.type = 'button';
    btn.textContent = _t('gic.button.delete', '削除');
    btn.title = _t('gic.title.delete', '現在表示中の画像をローカルディスクから削除する');
    btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (btn.disabled) return;

        btn.disabled = true;
        try {
            await deleteCurrentImage();
        } catch (err) {
            console.warn('[GIC] 画像削除エラー:', err);
            showBottomToast(_t('gic.toast.delete_failed', '画像の削除に失敗しました'), { type: 'error' });
        } finally {
            btn.disabled = false;
        }
    });

    document.body.appendChild(btn);
    return btn;
}

function positionUnregisterButton() {
    const unregBtn = document.getElementById(UNREGISTER_BUTTON_ID);
    const delBtn = document.getElementById(DELETE_IMAGE_BUTTON_ID);
    const toggleBtn = document.getElementById('toggle-chat-button');
    if (!toggleBtn) return;

    const toggleRect = toggleBtn.getBoundingClientRect();
    if (toggleRect.width === 0 || toggleRect.height === 0) {
        if (unregBtn) {
            unregBtn.style.setProperty('left', '-9999px', 'important');
            unregBtn.style.setProperty('top', '-9999px', 'important');
        }
        if (delBtn) {
            delBtn.style.setProperty('left', '-9999px', 'important');
            delBtn.style.setProperty('top', '-9999px', 'important');
        }
        return;
    }

    const gap = 5;
    const margin = 4;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // ★ T ボタンの左端を取得（削除/解除の左端を T 列に揃える）
    //   未配置時のフォールバックは chat_window_onoff.js の WCB_LEFT_OFFSET_PX (=53)
    const restoreBtn = document.getElementById('restore-panel-button');
    let tLeft = null;
    if (restoreBtn) {
        const r = restoreBtn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.left >= 0) tLeft = r.left;
    }
    if (tLeft === null) {
        const offset = window.S ? window.S(53) : 53;
        tLeft = toggleRect.left - offset;
    }

    // ── 解除ボタン: 💡 と同じ行、左端を T に揃える ──
    if (unregBtn && unregBtn.classList.contains('gic-unregister-visible')) {
        const btnW = unregBtn.offsetWidth || 50;
        const btnH = unregBtn.offsetHeight || 50;
        let unregLeft = tLeft;
        let top = toggleRect.top + (toggleRect.height - btnH) / 2;
        if (unregLeft < margin) unregLeft = margin;
        if (unregLeft + btnW > vw - margin) unregLeft = vw - margin - btnW;
        if (top < margin) top = margin;
        if (top + btnH > vh - margin) top = vh - margin - btnH;
        unregBtn.style.setProperty('position', 'fixed', 'important');
        unregBtn.style.setProperty('left', Math.round(unregLeft) + 'px', 'important');
        unregBtn.style.setProperty('top', Math.round(top) + 'px', 'important');
        unregBtn.style.setProperty('right', 'auto', 'important');
        unregBtn.style.setProperty('bottom', 'auto', 'important');
        unregBtn.style.setProperty('transform', 'none', 'important');
    }

    // ── 削除ボタン: 🎨 と同じ行、左端を T に揃える ──
    if (delBtn && delBtn.classList.contains('gic-delete-image-visible')) {
        const btnW = delBtn.offsetWidth || 50;
        const btnH = delBtn.offsetHeight || 50;
        const galleryBtn = document.getElementById(GALLERY_BUTTON_ID);
        let galleryTop = toggleRect.top - 55;
        let galleryH = 50;
        if (galleryBtn) {
            const gr = galleryBtn.getBoundingClientRect();
            if (gr.width > 0 && gr.height > 0 && gr.left >= 0 && gr.top >= 0) {
                galleryTop = gr.top;
                galleryH = gr.height;
            }
        }
        let delLeft = tLeft;
        let top = galleryTop + (galleryH - btnH) / 2;
        if (delLeft < margin) delLeft = margin;
        if (delLeft + btnW > vw - margin) delLeft = vw - margin - btnW;
        if (top < margin) top = margin;
        if (top + btnH > vh - margin) top = vh - margin - btnH;
        delBtn.style.setProperty('position', 'fixed', 'important');
        delBtn.style.setProperty('left', Math.round(delLeft) + 'px', 'important');
        delBtn.style.setProperty('top', Math.round(top) + 'px', 'important');
        delBtn.style.setProperty('right', 'auto', 'important');
        delBtn.style.setProperty('bottom', 'auto', 'important');
        delBtn.style.setProperty('transform', 'none', 'important');
    }
}

// ★ v8.6: refreshUnregisterButtonState 専用の除外セット
//   UNREGISTER_EXCLUDED_KEYS は stj_editor.js と共有しているため、
//   default キーの画像でも「削除/登録解除」ボタンを表示したい本関数では
//   別セットを使う（thumbnail のみサムネイル専用なので除外維持）。
const _UNREGISTER_BUTTON_EXCLUDED_KEYS = new Set(['thumbnail']);

function refreshUnregisterButtonState() {
    const unregBtn = document.getElementById(UNREGISTER_BUTTON_ID);
    const delBtn = document.getElementById(DELETE_IMAGE_BUTTON_ID);

    const hideAll = () => {
        if (unregBtn) {
            if (unregBtn.classList.contains('gic-unregister-visible')) {
                unregBtn.classList.remove('gic-unregister-visible');
            }
            unregBtn.style.setProperty('left', '-9999px', 'important');
            unregBtn.style.setProperty('top', '-9999px', 'important');
        }
        if (delBtn) {
            if (delBtn.classList.contains('gic-delete-image-visible')) {
                delBtn.classList.remove('gic-delete-image-visible');
            }
            delBtn.style.setProperty('left', '-9999px', 'important');
            delBtn.style.setProperty('top', '-9999px', 'important');
        }
        _currentRegisteredKeywords = null;
    };

    // キャラ未選択
    const charName = getCurrentCharacterName();
    if (!charName) { hideAll(); return; }

    // 現在表示中の画像 URL を取得
    let currentUrl = null;
    try {
        currentUrl = window.ImageDisplayExtension?.getCurrentImageUrl?.() || null;
    } catch (e) { /* ignore */ }
    if (!currentUrl) {
        console.debug('[GIC] refreshUnregisterButton: no currentUrl → hide');
        hideAll();
        return;
    }

    const fileName = extractBasename(currentUrl);
    if (!fileName) { hideAll(); return; }

    // image_display_extension を走査
    let char = null;
    try {
        const ctx = getContext();
        char = ctx?.characters?.[ctx?.characterId];
    } catch (e) { /* ignore */ }
    if (!char || char.name !== charName) { hideAll(); return; }

    const ext = char?.data?.extensions?.image_display_extension;
    if (!ext || typeof ext !== 'object') { hideAll(); return; }

    // ★ default キーも含めてマッチング（thumbnail のみ除外）
    const matches = [];
    for (const [key, val] of Object.entries(ext)) {
        if (_UNREGISTER_BUTTON_EXCLUDED_KEYS.has(key)) continue;
        const list = Array.isArray(val) ? val : (typeof val === 'string' ? [val] : []);
        for (const p of list) {
            if (typeof p !== 'string') continue;
            if (extractBasename(p) === fileName) {
                if (!matches.includes(key)) matches.push(key);
                break;
            }
        }
    }

    if (matches.length === 0) {
        console.debug(
            `[GIC] refreshUnregisterButton: "${fileName}" が image_display_extension に未登録 → hide`
        );
        hideAll();
        return;
    }

    // ★ 登録解除可能なキー（UNREGISTER_EXCLUDED_KEYS を除いたもの）
    const unregisterableKeys = matches.filter(k => !UNREGISTER_EXCLUDED_KEYS.has(k));

    _currentRegisteredKeywords = {
        charName,
        fileName,
        entryKeys: unregisterableKeys,   // 登録解除対象（default/thumbnail を除く）
        allMatchedKeys: matches,         // マッチした全キー（デバッグ用）
    };

    console.log(
        `[GIC] refreshUnregisterButton: ✅ visible ` +
        `(fileName="${fileName}", matches=[${matches.join(', ')}], ` +
        `unregisterable=[${unregisterableKeys.join(', ')}])`
    );

    // 登録解除ボタンは「登録解除可能キーが1つ以上」の時のみ表示
    if (unregBtn) {
        if (unregisterableKeys.length > 0) {
            unregBtn.classList.add('gic-unregister-visible');
        } else {
            unregBtn.classList.remove('gic-unregister-visible');
        }
    }
    // 削除ボタンは matches が1つ以上あれば表示（default のみでも可）
    if (delBtn) {
        delBtn.classList.add('gic-delete-image-visible');
    }

    positionUnregisterButton();
}

// 互換用エイリアス（他コードから呼ばれている場合に備える）
function updateUnregisterButtonVisibility() {
    refreshUnregisterButtonState();
}

async function unregisterCurrentImage() {
    if (!_currentRegisteredKeywords) {
        console.warn('[GIC] 登録解除: 対象画像が登録されていません');
        return false;
    }
    const { charName, fileName, entryKeys } = _currentRegisteredKeywords;
    if (!charName || !fileName || !Array.isArray(entryKeys) || entryKeys.length === 0) {
        return false;
    }

    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char || char.name !== charName) {
            console.warn('[GIC] 登録解除: キャラ不一致');
            return false;
        }

        const ext = char?.data?.extensions?.image_display_extension;
        if (!ext || typeof ext !== 'object') {
            console.warn('[GIC] 登録解除: image_display_extension なし');
            return false;
        }

        const newExt = { ...ext };
        let totalRemoved = 0;
        const removedKeys = [];

        for (const key of entryKeys) {
            const val = ext[key];
            if (val === undefined) continue;

            if (Array.isArray(val)) {
                const filtered = val.filter(p => {
                    if (typeof p !== 'string') return true;
                    if (extractBasename(p) === fileName) {
                        totalRemoved++;
                        return false;
                    }
                    return true;
                });
                if (filtered.length === 0) newExt[key] = [];
                else if (filtered.length === 1) newExt[key] = filtered[0];
                else newExt[key] = filtered;
                if (filtered.length < val.length) removedKeys.push(key);
            } else if (typeof val === 'string') {
                if (extractBasename(val) === fileName) {
                    newExt[key] = [];
                    totalRemoved++;
                    removedKeys.push(key);
                }
            }
        }

        if (totalRemoved === 0) {
            console.warn(`[GIC] 登録解除: "${fileName}" は対象セルに見つかりません`);
            return false;
        }

        // ★ 保存
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        char.data.extensions.image_display_extension = newExt;

        window.CharStore?.saveCharacterExtension?.(
            'image_display_extension',
            newExt,
            { immediate: true, replace: true }
        );

        window.dispatchEvent(new CustomEvent('lbe-image-map-updated', {
            detail: { charName, imageMap: newExt }
        }));

        // ★ 削除/登録解除された画像を即座に背景使用中止 → 次の画像へ切替
        //   （deleteCurrentImage も unregisterCurrentImage を呼ぶため、両方をカバー）
        window.dispatchEvent(new CustomEvent('gic-image-removed', {
            detail: {
                charName,
                removedFileName: fileName,
                removedKeys: [...removedKeys],
                imageMap: newExt,
            }
        }));

        console.log(`[GIC] ✅ 登録解除: "${fileName}" を [${removedKeys.join(', ')}] から削除`);

        // ★ 状態更新
        _currentRegisteredKeywords = null;
        refreshUnregisterButtonState();

        return true;
    } catch (e) {
        console.warn('[GIC] unregister error:', e);
        return false;
    }
}

function installGicSwitchGenerationHooks() {
    if (window._gicSwitchHooksInstalled) return;

    const stContext = typeof SillyTavern !== 'undefined' && typeof SillyTavern.getContext === 'function'
        ? SillyTavern.getContext()
        : null;

    const evSource = (typeof eventSource !== 'undefined' && eventSource) || stContext?.eventSource;
    const evTypes = (typeof event_types !== 'undefined' && event_types) || stContext?.eventTypes;

    if (!evSource || typeof evSource.on !== 'function' || !evTypes) {
        return;
    }

    window._gicSwitchHooksInstalled = true;

    if (evTypes.CHARACTER_SELECTED) {
        evSource.on(evTypes.CHARACTER_SELECTED, () => {
            onCharacterOrChatSwitchedForGic('CHARACTER_SELECTED');
        });
    }

    if (evTypes.CHAT_CHANGED) {
        evSource.on(evTypes.CHAT_CHANGED, () => {
            onCharacterOrChatSwitchedForGic('CHAT_CHANGED');
        });
    }
}

let _gicListenerWarmupTimer = null;
let _gicLastWarmupKey = '';
let _gicLastWarmupAt = 0;

function scheduleGicCharWarmup(source, delayMs = 350) {
    const targetChar = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';
    const gen = typeof onCharacterOrChatSwitchedForGic === 'function'
        ? onCharacterOrChatSwitchedForGic(source, targetChar)
        : 0;

    if (_gicListenerWarmupTimer) {
        clearTimeout(_gicListenerWarmupTimer);
        _gicListenerWarmupTimer = null;
    }

    _gicListenerWarmupTimer = setTimeout(() => {
        _gicListenerWarmupTimer = null;

        const currentChar = typeof getCurrentCharacterName === 'function' ? getCurrentCharacterName() : '';
        if (!currentChar) return;
        if (typeof isGicContextStillValid === 'function' && !isGicContextStillValid(currentChar, gen)) {
            return;
        }

        // 同一キャラへの短時間（1500ms以内）の重複ウォームアップを抑制
        const warmupKey = `${currentChar}`;
        const now = Date.now();
        if (_gicLastWarmupKey === warmupKey && (now - _gicLastWarmupAt) < 1500) {
            return;
        }
        _gicLastWarmupKey = warmupKey;
        _gicLastWarmupAt = now;

        if (typeof warmupImageMemoryCacheForChar === 'function') {
            warmupImageMemoryCacheForChar(currentChar).catch(() => {});
        }
        if (typeof prepareGalleryForCharacter === 'function') {
            prepareGalleryForCharacter().catch(() => {});
        }
    }, delayMs);
}

function setupListeners() {
    const safeOn = (type, handler) => { if (type && eventSource?.on) eventSource.on(type, handler); };
    safeOn(event_types.MESSAGE_RECEIVED, scanForGeneratedImages);
    safeOn(event_types.CHARACTER_MESSAGE_RENDERED, scanForGeneratedImages);
    safeOn(event_types.USER_MESSAGE_RENDERED, scanForGeneratedImages);
    if (event_types.MESSAGE_UPDATED) safeOn(event_types.MESSAGE_UPDATED, scanForGeneratedImages);
    if (event_types.MESSAGE_SWIPED) safeOn(event_types.MESSAGE_SWIPED, scanForGeneratedImages);

    if (event_types.CHAT_CHANGED) {
        safeOn(event_types.CHAT_CHANGED, () => {
            scanForGeneratedImages();
            scheduleGicCharWarmup('CHAT_CHANGED', 500);
        });
    }

    if (event_types.CHARACTER_SELECTED) {
        safeOn(event_types.CHARACTER_SELECTED, () => {
            _galleryPreparedFor = null;
            _galleryPreloadState = 'idle';
            scheduleGicCharWarmup('CHARACTER_SELECTED', 300);
        });
    }
}

window.GicDumpGallery = function () {
    const gallery = document.getElementById('gallery');
    if (!gallery) { console.log('[GicDumpGallery] #gallery が見つかりません'); return; }
    const lines = [];
    const walk = (el, depth) => {
        if (depth > 6) return;
        const cls = (el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 3).join('.');
        const attrs = [];
        if (el.id) attrs.push(`#${el.id}`);
        if (el.hasAttribute('data-ngsrc')) attrs.push('[data-ngsrc]');
        if (el.hasAttribute('data-src')) attrs.push('[data-src]');
        const rect = el.getBoundingClientRect();
        const size = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
        lines.push(`${'  '.repeat(depth)}${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${attrs.join('')} ${size}`);
        if (depth < 6) Array.from(el.children).slice(0, 10).forEach(c => walk(c, depth + 1));
    };
    walk(gallery, 0);
    console.log('[GicDumpGallery] ギャラリーDOM構造:\n' + lines.join('\n'));
};

// ============================================================
// ★ チャットウィンドウ移動に追従（resize 連動）
//   image-display.js の handleChatDragMove() が毎フレーム
//   window.dispatchEvent(new Event('resize')) を発火するため、
//   ドラッグ中もボタンが同期して動く。
// ============================================================
(function installGicResizeSync() {
    if (window.__gicResizeSyncInstalled) return;
    window.__gicResizeSyncInstalled = true;

    let raf = null;
    const sync = () => {
        raf = null;
        try { positionGalleryButton(); } catch (e) { /* ignore */ }
        try { positionUnregisterButton(); } catch (e) { /* ignore */ }
    };

    window.addEventListener('resize', () => {
        if (raf !== null) return;
        raf = requestAnimationFrame(sync);
    });

    console.log('[GIC] 🔄 チャットウィンドウ移動へのボタン追従を有効化しました');
})();

function exposeGicApi() {
    window.GicApi = {
        openGallery: () => openGalleryFromGic(),
        closeGallery: () => closeGalleryProgrammatically(),
        isOpen: () => isGalleryOpen(),

        // ★ 画像削除関連
        deleteCurrentImage,
        showDeleteConfirmDialog,
        
        // ★ GIC 側の override 状態を外部から参照できるようにする
        isOverrideMode: () => false,   // 背景生成モード廃止（互換用）
        isCombinedMode: () => true,    // 合体モード固定
        isCombinedPreparing: () => _combinedPrepActive, // ★
        setCombinedPrepActive,                          // ★
        lockUserInput,                                  // ★
        unlockUserInput,                                // ★
        isInputLocked: () => _inputLocked,              // ★
        
        // ★ 拡大ビュー用プロンプトオーバーレイ
        updatePromptOverlay,
        removePromptOverlay,
        
        ensureThumbnailForVideo,
        generateVideoThumbnailBlob,
        videoFileToThumbName,
        isThumbFileName,
        getCharName: getCurrentCharacterName,

        ensureImageThumbnail,
        generateImageThumbnailBlob,
        imageFileToThumbName,
        isImageThumbName,
        cleanupInvalidImgThumbs,
        cleanupOrphanThumbs,
        resolveOriginalFileName,
        _ensureImageThumbCached,      // ★ 追加
        _ensureVideoThumbCached,      // ★ 追加
        isAnimatedImage,
        getStaticFrameUrl,

        clearThumbCache: clearAllThumbCache,
        getThumbCacheStats: getThumbCacheStats,

        clearImageCache: clearAllImageCache,
        preloadImages: () => preloadGalleryImagesInBackground(),
        getImageCacheStats: async () => {
            const charName = getCurrentCharacterName();
            if (!charName) return { error: 'no charName' };
            let count = 0;
            try {
                const db = await openImgDB();
                count = await new Promise((resolve, reject) => {
                    const tx = db.transaction(IMG_DB_STORE, 'readonly');
                    const req = tx.objectStore(IMG_DB_STORE).count();
                    req.onsuccess = () => resolve(req.result || 0);
                    req.onerror = () => reject(req.error);
                });
            } catch (e) { /* ignore */ }
            return {
                charName,
                indexedDBCount: count,
                memoryBlobUrlCount: _imgBlobUrlCache.size,
                manifestCount: _imgThumbKnown.size,
                reverseMapCount: _imgThumbReverseMap.size,
                failedCount: _failedThumbs.size,
            };
        },
        warmupCache: () => {
            const charName = getCurrentCharacterName();
            if (charName) return warmupImageMemoryCacheForChar(charName);
            return Promise.resolve();
        },

        debugThumbState: async (charName) => {
            charName = charName || getCurrentCharacterName();
            if (!charName) return { error: 'no charName' };
            const stats = await getThumbCacheStats();
            const charKeys = stats.keys.filter(k => k.startsWith(charName + ':'));
            return {
                charName,
                indexedDBCount: charKeys.length,
                indexedDBKeys: charKeys,
                urlCacheSize: _thumbUrlCache.size,
                failedCount: _failedThumbs.size,
            };
        },

        resetFailedThumbs: () => {
            const n = _failedThumbs.size;
            _failedThumbs.clear();
            console.log(`[GIC] 🧹 失敗記録を ${n}件クリアしました`);
            return n;
        },

        // ★ 手動リフレッシュ（ヘッダーの「🔄 更新」ボタンと同じ処理）
        forceRefreshGallery: () => manualRefreshGallery(),

        // ★ 特定キャラの画像キャッシュを全クリア（ギャラリー更新用）
        clearImageCacheForChar,
        clearImageCacheForCharAndReload: async (charName) => {
            const n = await clearImageCacheForChar(charName);
            console.log(`[GIC] 🧹 ${charName} の画像キャッシュ ${n} 件をクリア`);
            return n;
        },

        // ★ 登録解除ボタン関連
        //   現在表示中の画像がセルに登録されていれば、その登録を解除する。
        //   複数キーワードに登録されている場合は全キーから削除する。
        unregisterCurrentImage,
        // ★ 画面下部トースト（stj_editor.js など他モジュールからも使えるように公開）
        showBottomToast,
        refreshUnregisterButton: () => refreshUnregisterButtonState(),
        getCurrentlyRegisteredImage: () => _currentRegisteredKeywords
            ? JSON.parse(JSON.stringify(_currentRegisteredKeywords))
            : null,

        forceGridLayout: () => enforceGalleryGridLayout(),
        // ★ 診断: ページネーション状態をダンプ
        debugPagination: () => {
            const gallery = document.getElementById('gallery');
            if (!gallery) return { error: 'no gallery' };
            const nGY2El = gallery.querySelector('.nGY2Gallery');
            const dots = document.querySelectorAll(
                '.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage'
            );
            const thumbs = gallery.querySelectorAll(
                '.nGY2GThumbnail, .nGY2GThumbnail_l1, .nGY2Item'
            );
            const attrValues = {};
            if (nGY2El) {
                [
                    'data-nanogallery2-pagination-totalpages',
                    'data-nanogallery2-totalpages',
                    'data-pagination-total',
                ].forEach(a => { attrValues[a] = nGY2El.getAttribute(a); });
            }
            return {
                dotsCount: dots.length,
                thumbsCount: thumbs.length,
                attrValues,
                containerW: Math.round(gallery.getBoundingClientRect().width),
                estimatedItemsPerPage: Math.round(gallery.getBoundingClientRect().width / 180) * 4,
                expectedTotalPages: Math.ceil(thumbs.length / (Math.floor(gallery.getBoundingClientRect().width / 180) * 4)),
            };
        },
    };

    window.GicDebugPageBlack = function() {
        const gallery = document.getElementById('gallery');
        if (!gallery) { console.log('[GicDebug] no gallery'); return; }
        const thumbs = gallery.querySelectorAll('.nGY2GThumbnail, .nGY2GThumbnail_l1');
        console.log(`[GicDebug] thumbs=${thumbs.length}`);
        thumbs.forEach((thumb, i) => {
            if (i > 4) return;
            const rect = thumb.getBoundingClientRect();
            const vis = rect.width > 0 && rect.height > 0;
            const thumbStyle = window.getComputedStyle(thumb);
            const nGY2TnImg = thumb.querySelector('.nGY2TnImg');
            const nGY2TnImgBack = thumb.querySelector('.nGY2TnImgBack');
            const nGY2TnImg2 = thumb.querySelector('.nGY2TnImg2');
            const imgEl = thumb.querySelector('.gic-gallery-image-cached') || thumb.querySelector('img');
            console.log(`[GicDebug] thumb[${i}] visible=${vis}`, {
                thumb: {
                    size: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
                    bg: thumbStyle.backgroundColor,
                    opacity: thumbStyle.opacity,
                    display: thumbStyle.display,
                    title: thumb.getAttribute('title'),
                },
                nGY2TnImg: nGY2TnImg ? {
                    bgImage: window.getComputedStyle(nGY2TnImg).backgroundImage.slice(0, 80),
                    opacity: window.getComputedStyle(nGY2TnImg).opacity,
                    display: window.getComputedStyle(nGY2TnImg).display,
                    zIndex: window.getComputedStyle(nGY2TnImg).zIndex,
                } : null,
                nGY2TnImgBack: nGY2TnImgBack ? {
                    bgColor: window.getComputedStyle(nGY2TnImgBack).backgroundColor,
                    bgImage: window.getComputedStyle(nGY2TnImgBack).backgroundImage.slice(0, 80),
                    opacity: window.getComputedStyle(nGY2TnImgBack).opacity,
                    display: window.getComputedStyle(nGY2TnImgBack).display,
                    zIndex: window.getComputedStyle(nGY2TnImgBack).zIndex,
                } : null,
                nGY2TnImg2: nGY2TnImg2 ? {
                    src: nGY2TnImg2.src?.slice(0, 80),
                    display: window.getComputedStyle(nGY2TnImg2).display,
                    visibility: window.getComputedStyle(nGY2TnImg2).visibility,
                    opacity: window.getComputedStyle(nGY2TnImg2).opacity,
                } : null,
                img: imgEl ? {
                    src: imgEl.src.slice(0, 80),
                    complete: imgEl.complete,
                    naturalWidth: imgEl.naturalWidth,
                    opacity: window.getComputedStyle(imgEl).opacity,
                    display: window.getComputedStyle(imgEl).display,
                    zIndex: window.getComputedStyle(imgEl).zIndex,
                } : null,
            });
        });
    };

    console.log('[GIC] ✅ window.GicApi を公開しました');
}

// ============================================================
// ★ nanogallery2 の galleryMaxRows を 4 に強制
//   ★ コンテナ幅を 568px に固定し、thumbnailWidth = 189px (568/3) で
//     3列 × 4行 = 12アイテム/ページを強制
// ============================================================
(function patchNanogallery2For3Cols4Rows() {
    if (window.__gicNG2Patched) return;
    if (typeof window.$ === 'undefined' || !window.$.fn || typeof window.$.fn.nanogallery2 !== 'function') {
        if (!window.__gicNG2PatchRetryTimer) {
            window.__gicNG2PatchRetryTimer = setTimeout(() => {
                window.__gicNG2PatchRetryTimer = null;
                patchNanogallery2For3Cols4Rows();
            }, 500);
        }
        return;
    }
    if (window.__gicNG2PatchRetryTimer) {
        clearTimeout(window.__gicNG2PatchRetryTimer);
        window.__gicNG2PatchRetryTimer = null;
    }
    window.__gicNG2Patched = true;
    const orig = window.$.fn.nanogallery2;
    window.$.fn.nanogallery2 = function(options) {
        try {
            if (options && typeof options === 'object' && !Array.isArray(options)) {
                const S = window.S || ((px) => px);
                const TARGET_W = S(480 + 88); // GALLERY_WINDOW_WIDTH_EXTRA (88)
                const containerEl = this[0];
                if (containerEl) {
                    try {
                        containerEl.style.setProperty('width', TARGET_W + 'px', 'important');
                        containerEl.style.setProperty('max-width', TARGET_W + 'px', 'important');
                        containerEl.style.setProperty('min-width', TARGET_W + 'px', 'important');
                    } catch (e) { /* ignore */ }
                }
                if (typeof options.galleryMaxRows === 'number' && options.galleryMaxRows > 4) {
                    console.log('[GIC] 🎯 galleryMaxRows:', options.galleryMaxRows, '→ 4');
                    options.galleryMaxRows = 4;
                }
                const thumbnailW = Math.floor(TARGET_W / 3);
                console.log('[GIC] 🎯 3列強制: container=' + TARGET_W + 'px, thumbnailWidth=' + thumbnailW + 'px');
                options.thumbnailWidth = thumbnailW + 'px';
                options.thumbnailHeight = S(180);
            }
        } catch (e) { /* ignore */ }
        return orig.apply(this, arguments);
    };
    console.log('[GIC] ✅ nanogallery2 patch installed (3列 × 4行 = 12アイテム/ページ強制)');
})();

// ============================================================
// ★ #dragGallery 幅を 760px に事前固定（4列分）
// ============================================================
(function installDragGalleryWidthForcer() {
    if (window.__gicDragGalleryWidthForcer) return;
    window.__gicDragGalleryWidthForcer = true;

    const PARENT_W = 560;

    const forceWidth = (dg) => {
        if (!dg) return;
        const S = window.S || ((px) => px);
        const w = S(PARENT_W);
        dg.style.setProperty('width', w + 'px', 'important');
        dg.style.setProperty('min-width', w + 'px', 'important');
        dg.style.setProperty('max-width', w + 'px', 'important');
        dg.style.setProperty('box-sizing', 'border-box', 'important');
    };

    forceWidth(document.getElementById('dragGallery'));

    const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node.nodeType !== 1) continue;
                if (node.id === 'dragGallery') {
                    forceWidth(node);
                    continue;
                }
                if (node.querySelector) {
                    const dg = node.querySelector('#dragGallery');
                    if (dg) forceWidth(dg);
                }
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    console.log('[GIC] ✅ #dragGallery 幅事前固定オブザーバを設置しました (3列対応: 560px)');
})();

function initializeGIC() {
    if (window.__gicInitialized) {
        console.log('[GIC] initializeGIC() は既に実行済みのためスキップ');
        return;
    }
    window.__gicInitialized = true;
    console.log('[GIC] 初期化開始');
    loadPersistedState();
    
    // ★ 言語変更を監視してボタンラベルを再翻訳
    if (window.ExpI18n?.onLanguageChange) {
        window.ExpI18n.onLanguageChange(() => {
            const _t = (k, fb) => window.ExpI18n.t(k, fb);
            try {
                updateBulkDeleteButton();
                updateHeaderDeleteButtonState();
                updateBulkDeleteBanner();
                const rb = document.getElementById('gic-refresh-gallery-button');
                if (rb && !rb.disabled) rb.textContent = _t('gic.button.refresh', '🔄 更新');
                const ub = document.getElementById('gic-unregister-button');
                if (ub) {
                    ub.textContent = _t('gic.button.unregister', '解除');
                    ub.title = _t('gic.title.unregister', '現在表示中の画像をセルから登録解除する');
                }
                const db = document.getElementById('gic-delete-image-button');
                if (db) {
                    db.textContent = _t('gic.button.delete', '削除');
                    db.title = _t('gic.title.delete', '現在表示中の画像をローカルディスクから削除する');
                }
                const hdb = document.getElementById('gic-header-delete-button');
                if (hdb) hdb.textContent = `🗑 ${_t('common.delete', '削除')}`;
                const gb = document.getElementById('gic-open-gallery-button');
                
                // ★ 開いているプロンプトオーバーレイのラベルも再翻訳
                document.querySelectorAll('.gic-prompt-overlay').forEach(ov => {
                    const kw = ov.querySelector('.gic-keyword-label-btn');
                    if (kw) kw.textContent = _t('gic.prompt.keyword', 'キーワード');
                    const cp = ov.querySelector('.gic-prompt-copy');
                    if (cp) cp.textContent = _t('gic.prompt.copy_prompt', 'プロンプトをコピー');
                    const cn = ov.querySelector('.gic-negative-prompt-copy');
                    if (cn) cn.textContent = _t('gic.prompt.copy_negative', 'ネガティブをコピー');
                    const cb = ov.querySelector('.gic-both-prompt-copy');
                    if (cb) cb.textContent = _t('gic.prompt.copy_both', '両方コピー');
                });

                // ★ 一括選択バナーも再翻訳
                updateBulkDeleteBanner();
                
                if (gb) gb.title = _t('gic.title.gallery_open', 'SillyTavern公式ギャラリーを開く');
            } catch (e) {
                console.warn('[GIC] language change refresh error:', e);
            }
        });
    }
    
    installBulkDeleteDocumentHandlers();

    // ★ 画像マップ更新時に登録解除ボタン状態を即座に更新
    //   （JSON 編集画面でのドラッグ＆ドロップ追加や削除を検知）
    window.addEventListener('lbe-image-map-updated', () => {
        refreshUnregisterButtonState();
        updateKeywordFilterDropdownOptions();
    });

    window.addEventListener('resize', () => {
        if (!isGalleryOpen()) return;
        try { restructureGalleryHeader(); } catch (e) { /* ignore */ }
    });
    
    // ★ ImageDisplay の背景が切り替わった時に更新
    //   ImageDisplayExtension には change イベントが無いため、
    //   ポーリングで補完するが、手動切替時は下記でも検知できる
    window.addEventListener('gic-image-display-changed', () => {
        refreshUnregisterButtonState();
    });
    
    installGalleryCloseInterceptor();
    setupImmediateThumbCacheInterceptor();
    setupHoverPreload();

    const charName = getCurrentCharacterName();
    if (charName) {
        warmupImageMemoryCacheForChar(charName).catch(() => {});
    }

    document.addEventListener('click', (e) => {
        if (!e.target) return;
        const isPager = e.target.closest(
            '.nGY2paginationRectangle, .nGY2paginationRectangleCurrentPage, .gic-pagination-page, .gic-pagination-nav'
        );
        if (!isPager) return;
        handlePageSwitchAsync().catch(err => console.warn('[GIC] page switch error:', err));
    }, true);

    setupGalleryDedupeObserver();
    setupGalleryDragToJson();
    createGalleryButton();
    createUnregisterButton();
    createDeleteImageButton();   // ★ 追加
    setupListeners();
    setupGalleryObserverForGic();
    installFastPreviewOpen();
    exposeGicApi();

    validatePersistedState().catch(e => console.warn('[GIC] 永続化状態の検証に失敗:', e));
    ensureSdSourceConsistency().catch(e => console.warn('[GIC] SDソース整合性チェックに失敗:', e));

    let _periodicSyncRunning = false;
    if (!window.__gicMainSyncTimer) {
        window.__gicMainSyncTimer = setInterval(async () => {
            if (_periodicSyncRunning) return;
            _periodicSyncRunning = true;
            try {
                await scanForGeneratedImages();
                syncGalleryButtonVisibility();
                markGeneratedMessagesInDom();
                positionGalleryButton();
                refreshUnregisterButtonState();
                positionStatusMessage();
                if (isGalleryOpen() && !_pageSwitchInProgress) {
                    applyGalleryLayout();
                    hideGalleryUploadMessage();
                    const pager = document.querySelector('.gic-pagination-pager');
                    if (pager) positionPager(pager);
                }
            } catch (e) {
                console.warn('[GIC] 定期状態同期エラー:', e);
            } finally {
                _periodicSyncRunning = false;
            }
        }, 3000);
    }

    if (!window.__gicGalleryPosGuardTimer) {
        window.__gicGalleryPosGuardTimer = setInterval(() => {
            if (window.__gicDragInProgress) return;
            if (_pageSwitchInProgress) return;
            if (Date.now() < (window.__gicNoLayoutUntil || 0)) return;
            if (!isGalleryOpen()) return;
            const g = document.getElementById('gallery');
            if (!g) return;
            const cs = getComputedStyle(g);
            if (cs.position !== 'fixed' || cs.left !== '0px' || cs.top !== '0px') {
                g.style.setProperty('position', 'fixed', 'important');
                g.style.setProperty('left', '0', 'important');
                g.style.setProperty('top', '0', 'important');
                g.style.setProperty('bottom', '0', 'important');
                g.style.setProperty('transform', 'none', 'important');
            }
        }, 500);
    }

    scanForGeneratedImages();
    syncGalleryButtonVisibility();
    applyGalleryLayout();
    try { setupGalleryVideoThumbs(); } catch (e) { /* ignore */ }

    setTimeout(async () => {
        try {
            await cleanupDiskThumbnailsOnce();
        } catch (e) {
            console.warn('[GIC] 起動時クリーンアップでエラー:', e);
        }
    }, 2000);

    // ★ セルモーダル／JSONモーダル内サムネイルクリック後の拡大画像にもプロンプトオーバーレイを表示
    (function setupCellModalPromptOverlay() {
        if (window.__gicCellModalPromptOverlayInstalled) return;
        window.__gicCellModalPromptOverlayInstalled = true;
        gicOverlayLog('setupCellModalPromptOverlay installed');

        function isExpandedZoomBox(el) {
            if (!el) return false;
            if (el.closest('.stj-cell-modal-slot') && !el.closest('#stj_media_zoom, .stj-media-zoom')) {
                return false;
            }
            const isExplicitZoom = Boolean(
                el.matches('#stj_media_zoom, .stj-media-zoom, [class*="zoom"], [class*="lightbox"]') ||
                el.closest('#stj_media_zoom, .stj-media-zoom, [class*="zoom"], [class*="lightbox"]')
            );
            if (!isExplicitZoom) return false;

            const rect = el.getBoundingClientRect();
            const cs = window.getComputedStyle(el);
            return (
                rect.width > 120 &&
                rect.height > 120 &&
                cs.display !== 'none' &&
                cs.visibility !== 'hidden'
            );
        }

        function findCandidateContainers() {
            const containers = new Set();

            const zoomNodes = document.querySelectorAll(
                '#stj_media_zoom, .stj-media-zoom, [id*="cell"][id*="modal"] [class*="zoom"], [class*="cell"][class*="modal"] [class*="zoom"], [class*="cell"][class*="modal"] [class*="lightbox"]'
            );

            zoomNodes.forEach((node) => {
                const box = node.matches('#stj_media_zoom, .stj-media-zoom, [class*="zoom"], [class*="lightbox"]')
                    ? node
                    : node.closest('#stj_media_zoom, .stj-media-zoom, [class*="zoom"], [class*="lightbox"]');
                if (!box || !isExpandedZoomBox(box)) return;

                const img = box.querySelector('img, video, canvas');
                if (!img) return;
                const iRect = img.getBoundingClientRect();
                if (iRect.width < 120 || iRect.height < 120) return;

                containers.add(box);
            });

            return Array.from(containers);
        }

        function cleanupNonZoomOverlays() {
            document.querySelectorAll('.' + PROMPT_OVERLAY_CLASS).forEach((ov) => {
                const host = ov.parentElement;
                if (!host || !isExpandedZoomBox(host)) {
                    ov.remove();
                    if (host) {
                        host.classList.remove('gic-split-host');
                        if (host.style.position === 'relative') {
                            host.style.position = '';
                        }
                    }
                }
            });
        }

        const syncModalPreviews = (reason = 'mutation') => {
            const list = findCandidateContainers();
            gicOverlayLog('syncModalPreviews triggered:', { reason, candidateCount: list.length });
            list.forEach((box) => {
                updatePromptOverlay(box);
            });
        };

        // クリック直後にもスキャン（拡大画像がDOM生成・表示されるタイミングを捕捉）
        document.addEventListener('click', (e) => {
            const target = e.target;
            const img = target?.tagName === 'IMG' ? target : target?.closest?.('img');
            if (img && !img.closest('#gallery, [id*="gallery"]')) {
                gicOverlayLog('non-gallery <img> clicked:', {
                    src: img.currentSrc || img.src,
                    className: img.className,
                    parentClass: img.parentElement?.className,
                });
            }
            setTimeout(() => syncModalPreviews('click+50ms'), 50);
            setTimeout(() => syncModalPreviews('click+250ms'), 250);
        }, true);

    installGicSwitchGenerationHooks()

    let isSyncing = false;
        let debounceTimer = null;

        const runSync = (reason) => {
            if (isSyncing) return;
            isSyncing = true;
            try {
                mo.disconnect();
                syncModalPreviews(reason);
            } finally {
                isSyncing = false;
                mo.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['src', 'data-expanded'],
                });
            }
        };

        const mo = new MutationObserver((mutations) => {
            if (isSyncing) return;
            const hasRelevantChange = mutations.some((m) => {
                if (m.type === 'childList') {
                    // 自分のオーバーレイ追加・削除だけの変化は無視
                    const touchedNodes = [...m.addedNodes, ...m.removedNodes];
                    if (
                        touchedNodes.length > 0 &&
                        touchedNodes.every(
                            (n) => n.nodeType === 1 && n.classList?.contains(PROMPT_OVERLAY_CLASS)
                        )
                    ) {
                        return false;
                    }
                    return touchedNodes.length > 0;
                }
                return m.type === 'attributes';
            });
            if (!hasRelevantChange) return;

            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => runSync('mutation'), 250);
        });

        mo.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src', 'data-expanded'],
        });
    })();
    
}

function bootstrapGIC() {
    if (window.__gicBootstrapped) return;
    window.__gicBootstrapped = true;
    let started = false;
    let fallbackTimer = null;
    const startOnce = () => {
        if (started) return;
        started = true;
        if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
        try {
            if (document.body) initializeGIC();
            else setTimeout(() => {
                if (document.body) initializeGIC();
                else document.addEventListener('DOMContentLoaded', initializeGIC);
            }, 100);
        } catch (e) {
            console.error('[GIC] 初期化中に例外:', e);
        }
    };

    if (eventSource && event_types && event_types.APP_READY) {
        eventSource.on(event_types.APP_READY, startOnce);
        fallbackTimer = setTimeout(startOnce, 5000);
    } else {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startOnce);
        else startOnce();
    }
}

// ============================================================
// ★ 万一 warmUpGallery が失敗してギャラリーが残った場合の安全網
// ============================================================
(function installGalleryAutoCloseGuard() {
    if (window.__gicGalleryAutoCloseInstalled) return;
    window.__gicGalleryAutoCloseInstalled = true;

    let _lastUserOpenTime = 0;
    // ★ ユーザーが明示的にギャラリーを開いたか（このフラグが立っている間は絶対に閉じない）
    let _userExplicitlyOpened = false;
    const USER_GRACE_MS = 2000;

    // ★ 「プログラムから意図的に再オープン中」を表す一時フラグ
    //    このフラグが立っている間は、ユーザー明示オープンでなくても
    //    強制クローズを抑止する（自前の refreshGalleryAfterBulkDelete 用）
    let _pendingReopenAt = 0;
    const PENDING_REOPEN_GRACE_MS = 15000;

    // warmup 中かどうか（この間はユーザー意図なしとみなす）
    const isWarmupRunning = () => (typeof warmupState !== 'undefined' && warmupState === 'running');

    function isPendingReopen() {
        if (!_pendingReopenAt) return false;
        if (Date.now() - _pendingReopenAt > PENDING_REOPEN_GRACE_MS) {
            _pendingReopenAt = 0;
            return false;
        }
        return true;
    }

    const USER_TRIGGERS = [
        '#gic-open-gallery-button',
        '[forchar="gallery"]',
        '#gallery_button',
        '.gallery-button',
        '.drawer-icon[title*="allery" i]',
        '.drawer-icon[title*="ギャラリー"]',
    ];
    ['pointerdown', 'click'].forEach(t => {
        document.addEventListener(t, (e) => {
            // ★ warmup 中の programmatic click（el.click()）はユーザー意図とみなさない
            if (isWarmupRunning()) return;
            for (const sel of USER_TRIGGERS) {
                if (e.target?.closest?.(sel)) {
                    _lastUserOpenTime = Date.now();
                    _userExplicitlyOpened = true;   // ★ ユーザー意図フラグを立てる
                    return;
                }
            }
        }, true);
    });
    
    // ============================================================
    // ★ ギャラリー内部の「フォルダ変更」「復元」「削除モード」など、
    //    STがギャラリーを閉じて開き直す操作を検知して、
    //    その再オープンを「ユーザー意図」かつ「プログラム的再オープン」として扱う。
    // ============================================================
    const GALLERY_REFRESH_TRIGGERS = [
        '.right_menu_button[title="Change gallery folder"]',
        '.right_menu_button[title="Restore gallery folder"]',
        '.right_menu_button[title="Delete mode"]',
        '.gallery-folder-input',
    ];
    ['pointerdown', 'click'].forEach(t => {
        document.addEventListener(t, (e) => {
            if (isWarmupRunning()) return;
            for (const sel of GALLERY_REFRESH_TRIGGERS) {
                if (e.target?.closest?.(sel)) {
                    _lastUserOpenTime = Date.now();
                    _userExplicitlyOpened = true;
                    _pendingReopenAt = Date.now();
                    return;
                }
            }
        }, true);
    });
    
    // ★ 外部（triggerAction / warmUpGallery 中断時）からユーザー意図を明示マークするフック
    window.__gicMarkUserOpened = () => {
        _lastUserOpenTime = Date.now();
        _userExplicitlyOpened = true;
    };
    window.__gicIsUserOpened = () => _userExplicitlyOpened;

    // ★ 外部（refreshGalleryAfterBulkDelete）から「再オープン中」をマークするフック
    window.__gicMarkPendingReopen = () => {
        _pendingReopenAt = Date.now();
    };
    window.__gicClearPendingReopen = () => {
        _pendingReopenAt = 0;
    };

    // ---- (A) 新規 #gallery 要素を監視して即 display:none ----
    function forceHideNewGallery(g) {
        if (!g) return;

        // ★ ユーザー明示オープン後は絶対に hide しない
        if (_userExplicitlyOpened) {
            console.debug('[GIC] auto-close guard: user-opened のため hide スキップ');
            return;
        }
        if (isPendingReopen()) return;
        const userOpened = (Date.now() - _lastUserOpenTime) < USER_GRACE_MS;
        if (userOpened) return;

        g.style.setProperty('display', 'none', 'important');
        g.style.setProperty('visibility', 'hidden', 'important');
    }

    const mo = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node.nodeType !== 1) continue;
                let g = null;
                if (node.id === 'gallery') g = node;
                else if (node.querySelector) g = node.querySelector('#gallery');
                if (g) {
                    if (_userExplicitlyOpened) continue;   // ★ ユーザーオープン中は無視
                    if (isPendingReopen()) continue;        // ★ 自前再オープン中は無視
                    console.log('[GIC] 🚫 新規 #gallery を検出 → 即時 hide');
                    forceHideNewGallery(g);
                }
            }
        }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    // ---- (B) 既存 #gallery の style 変化も監視 ----
    function attachStyleObserver(g) {
        if (!g || g.dataset.gicStyleObserved === '1') return;
        g.dataset.gicStyleObserved = '1';
        const so = new MutationObserver(() => {
            if (_userExplicitlyOpened) return;   // ★ ユーザーオープン中は無視
            if (isPendingReopen()) return;        // ★ 自前再オープン中は無視
            if ((Date.now() - _lastUserOpenTime) < USER_GRACE_MS) return;
            if (isWarmupRunning()) return;
            const cs = window.getComputedStyle(g);
            if (cs.display !== 'none') {
                g.style.setProperty('display', 'none', 'important');
            }
        });
        so.observe(g, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    
    function attachAllExisting() {
        const g = document.getElementById('gallery');
        if (g) attachStyleObserver(g);
    }
    attachAllExisting();
    if (!window.__gicAutoCloseAttachTimer) {
        window.__gicAutoCloseAttachTimer = setInterval(attachAllExisting, 500);
    }
    
    attachAllExisting();

// ---- (C) 既存ポーリングの安全網（バックアップ） ----
    const runAutoCloseCheck = () => {
        if (isWarmupRunning()) return;
        if (!isGalleryOpen()) {
            // ★ pending reopen 中、または直近のユーザー操作から猶予期間内は
            //    _userExplicitlyOpened をリセットしない。
            //    DOM 再構築の一瞬の false や、フォルダ変更中の close→open で
            //    フラグが落ちて再オープン直後に閉じられるのを防ぐ。
            if (isPendingReopen()) return;
            if (Date.now() - _lastUserOpenTime < USER_GRACE_MS) return;
            _userExplicitlyOpened = false;
            return;
        }
        if (_userExplicitlyOpened) return;   // ★ ユーザーが開いた場合は絶対に閉じない
        if (isPendingReopen()) return;        // ★ 自前再オープン中は閉じない
        if (Date.now() - _lastUserOpenTime < USER_GRACE_MS) return;
        console.log('[GIC] 🚫 ユーザー操作なしのギャラリーを検出 → 強制クローズ');
        try { hideGalleryAttachmentsImmediately('auto-open guard'); } catch (e) {}
        let attempts = 0;
        const retry = setInterval(() => {
            attempts++;
            // ★ リトライ中にユーザーが開いた / pending reopen の場合は中止
            if (_userExplicitlyOpened) { clearInterval(retry); return; }
            if (isPendingReopen()) { clearInterval(retry); return; }
            if (!isGalleryOpen()) { clearInterval(retry); return; }
            if (attempts > 10) { clearInterval(retry); return; }
            try { hideGalleryAttachmentsImmediately('auto-open guard retry'); } catch (e) {}
        }, 150);
    };
    if (!window.__gicAutoCloseGuardTimer) {
        window.__gicAutoCloseGuardTimer = setInterval(runAutoCloseCheck, 400);
    }

    console.log('[GIC] 🛡️ ギャラリー自動クローズガードを設置（MutationObserver + ポーリング、ユーザー明示オープン対応）');
})();

bootstrapGIC();

export async function activate() {
    console.log('[GIC] activate() が呼ばれました');
    if (!window.__gicInitialized) {
        initializeGIC();
    } else {
        installBulkDeleteDocumentHandlers();
        installGalleryCloseInterceptor();
        setupImmediateThumbCacheInterceptor();
        setupGalleryDedupeObserver();
        setupGalleryDragToJson();
        if (!document.getElementById(GALLERY_BUTTON_ID)) createGalleryButton();
        setupGalleryObserverForGic();
        installFastPreviewOpen();
        exposeGicApi();
        applyGalleryLayout();
    }
    console.log('[GIC] ✅ Generate Image Controller: アクティベート完了');
}
