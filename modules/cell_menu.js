// modules/cell_menu.js
(function () {
    if (window.__stjCellMenuInstalled) return;
    window.__stjCellMenuInstalled = true;

    const MENU_ID = 'stj_cell_context_menu';
    const STYLE_ID = 'stj-cell-context-menu-style';
    const CONFIRM_ID = 'stj_cell_delete_confirm_dialog';
    const BRANCH_DIALOG_ID = 'stj_branch_input_dialog';
    const CENTER_GAP_PX = 100;
    const PENDING_NEW_ENTRY_NAME_TTL_MS = 5000;

    function wait(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }    

    let currentTargetCell = null;
    window.__stjBranchNameGuard = window.__stjBranchNameGuard || new Map();
    let pendingBranchDraft = null;
    let pendingNewEntryNameTimer = null;

    function setPendingNewEntryName(rawName) {
        const cleaned = String(rawName ?? '').trim();
        if (pendingNewEntryNameTimer) {
            clearTimeout(pendingNewEntryNameTimer);
            pendingNewEntryNameTimer = null;
        }
        if (!cleaned) {
            window.__stjPendingNewEntryName = '';
            return;
        }
        window.__stjPendingNewEntryName = cleaned;
        pendingNewEntryNameTimer = setTimeout(() => {
            if (window.__stjPendingNewEntryName === cleaned) {
                window.__stjPendingNewEntryName = '';
            }
            pendingNewEntryNameTimer = null;
        }, PENDING_NEW_ENTRY_NAME_TTL_MS);
    }

    function clearPendingNewEntryName() {
        if (pendingNewEntryNameTimer) {
            clearTimeout(pendingNewEntryNameTimer);
            pendingNewEntryNameTimer = null;
        }
        window.__stjPendingNewEntryName = '';
    }

    async function applyNameAndKeyToNewEntry(worldName, uid, entryEl, rawName) {
        const name = String(rawName ?? '').trim();
        if (!name) return false;

        const keyArr = name.split(',').map((s) => s.trim()).filter(Boolean);
        const resolvedWorld =
            worldName ||
            window.LorebookExpansion?.getChoicesWorldName?.() ||
            window.LorebookExpansion?.getCurrentWorldName?.() ||
            null;

        const wiCandidates = [
            window.SillyTavern?.getContext?.()?.world_info,
            window.world_info,
        ].filter(Boolean);

        for (const wi of wiCandidates) {
            if (!resolvedWorld || !wi[resolvedWorld]?.entries) continue;
            const entries = wi[resolvedWorld].entries;
            const target =
                (uid !== null && uid !== undefined && uid !== ''
                    ? (entries[uid] ||
                        entries[Number(uid)] ||
                        Object.values(entries).find((e) => e && String(e.uid) === String(uid)))
                    : null) || null;

            if (target && typeof target === 'object') {
                target.comment = name;
                target.key = keyArr;
            }
        }

        const resolvedEntryEl =
            entryEl ||
            (uid !== null && uid !== undefined && uid !== ''
                ? document.querySelector(`.world_entry[uid="${CSS.escape(String(uid))}"]`)
                : null);

        if (resolvedEntryEl) {
            const commentEl = resolvedEntryEl.querySelector('textarea[name="comment"], input[name="comment"]');
            if (commentEl) {
                commentEl.value = name;
                commentEl.dispatchEvent(new Event('input', { bubbles: true }));
                commentEl.dispatchEvent(new Event('change', { bubbles: true }));
            }

            const keyEl = resolvedEntryEl.querySelector('textarea[name="key"], input[name="key"]');
            if (keyEl) {
                keyEl.value = name;
                keyEl.dispatchEvent(new Event('input', { bubbles: true }));
                keyEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        return true;
    }

    window.STJApplyNameAndKeyToNewEntry = applyNameAndKeyToNewEntry;

    function isAnyCellModalOpen() {
        const cellModal = document.getElementById('stjcellmodal');
    
        if (!cellModal) {
            return false;
        }
    
        const computedStyle = window.getComputedStyle(cellModal);
        const rect = cellModal.getBoundingClientRect();
    
        const isVisible =
            computedStyle.display !== 'none' &&
            computedStyle.visibility !== 'hidden' &&
            Number.parseFloat(computedStyle.opacity || '1') > 0 &&
            rect.width > 0 &&
            rect.height > 0;
    
        if (isVisible) {
            console.log('[STJ Branch Debug] セル編集モーダルは表示中です', {
                display: computedStyle.display,
                visibility: computedStyle.visibility,
                opacity: computedStyle.opacity,
                width: rect.width,
                height: rect.height,
            });
        }
    
        return isVisible;
    }
    
    function getCellLabelForConfirm(cell) {
        if (!cell) return 'このセル';
        const kwInput = cell.querySelector('input[type="text"], textarea, .stj-keyword-text');
        const raw = kwInput?.value ?? kwInput?.textContent ?? cell.textContent ?? '';
        let cleaned = String(raw).replace(/\s+/g, ' ').trim();
        cleaned = cleaned.replace(/^プレビュー\s+/, '').trim();
        return cleaned ? `「${cleaned.slice(0, 60)}」` : 'このセル';
    }

    function extractCellIdentifiers(cell) {
        if (!cell) return {};
        const ds = cell.dataset || {};
        const kwInput = cell.querySelector('input[type="text"], textarea, .stj-keyword-text');
        const rawText = kwInput?.value ?? kwInput?.textContent ?? cell.textContent ?? '';
        const cleanedLabel = String(rawText)
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^プレビュー\s+/, '')
            .trim();

        return {
            uid: ds.uid || ds.entryUid || ds.entryId || null,
            comment: ds.comment || null,
            keyword: ds.keyword || ds.cellKey || null,
            label: cleanedLabel || null,
        };
    }

    function showDeleteConfirmDialog(label) {
        return new Promise((resolve) => {
            const existing = document.getElementById(CONFIRM_ID);
            if (existing) existing.remove();

            const backdrop = document.createElement('div');
            backdrop.id = CONFIRM_ID;
            backdrop.style.cssText = [
                'position: fixed',
                'inset: 0',
                'z-index: 40000',
                'display: flex',
                'align-items: center',
                'justify-content: center',
                'background: rgba(0, 0, 0, 0.72)',
                'padding: 16px',
            ].join(';');

            const box = document.createElement('div');
            box.style.cssText = [
                'min-width: 340px',
                'max-width: 600px',
                'padding: 24px 28px',
                'background: #1a202c',
                'color: #ffffff',
                'border: 2px solid #f56565',
                'border-radius: 10px',
                'box-shadow: 0 16px 48px rgba(0, 0, 0, 0.85)',
                'display: flex',
                'flex-direction: column',
                'gap: 14px',
                'text-align: center',
            ].join(';');

            const mainMsg = document.createElement('div');
            mainMsg.textContent = `${label} を削除しますか？`;
            mainMsg.style.cssText = [
                'font-size: calc(var(--exp-scale, 1) * 26px)',
                'font-weight: 900',
                'line-height: 1.4',
                'color: #fff5f5',
                'word-break: break-word',
            ].join(';');

            const subMsg = document.createElement('div');
            subMsg.textContent = '（「はい」を押すと削除を実行します）';
            subMsg.style.cssText = [
                'font-size: calc(var(--exp-scale, 1) * 18px)',
                'font-weight: 700',
                'line-height: 1.4',
                'color: #fed7d7',
            ].join(';');

            const btnRow = document.createElement('div');
            btnRow.style.cssText = [
                'display: flex',
                'justify-content: center',
                'gap: 16px',
                'margin-top: 8px',
            ].join(';');

            const yesBtn = document.createElement('button');
            yesBtn.type = 'button';
            yesBtn.textContent = 'はい';
            yesBtn.style.cssText = [
                'padding: 10px 28px',
                'font-size: calc(var(--exp-scale, 1) * 18px)',
                'font-weight: 900',
                'background: #c53030',
                'color: #ffffff',
                'border: 2px solid #feb2b2',
                'border-radius: 6px',
                'cursor: pointer',
            ].join(';');

            const noBtn = document.createElement('button');
            noBtn.type = 'button';
            noBtn.textContent = 'キャンセル';
            noBtn.style.cssText = [
                'padding: 10px 24px',
                'font-size: calc(var(--exp-scale, 1) * 16px)',
                'font-weight: 700',
                'background: #4a5568',
                'color: #edf2f7',
                'border: 1px solid #a0aec0',
                'border-radius: 6px',
                'cursor: pointer',
            ].join(';');

            const cleanup = (result) => {
                window.removeEventListener('keydown', onKeyDown, true);
                backdrop.remove();
                resolve(result);
            };

            const onKeyDown = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    cleanup(false);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    cleanup(true);
                }
            };

            yesBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                cleanup(true);
            });

            noBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                cleanup(false);
            });

            backdrop.addEventListener('pointerdown', (e) => {
                if (e.target === backdrop) {
                    e.stopPropagation();
                    cleanup(false);
                }
            });

            window.addEventListener('keydown', onKeyDown, true);

            btnRow.appendChild(yesBtn);
            btnRow.appendChild(noBtn);
            box.appendChild(mainMsg);
            box.appendChild(subMsg);
            box.appendChild(btnRow);
            backdrop.appendChild(box);
            document.body.appendChild(backdrop);

            yesBtn.focus();
        });
    }

    function _stjCollectTargetKeywords(identifiers) {
        const keys = new Set();
        const candidates = [
            identifiers?.keyword,
            identifiers?.comment,
            identifiers?.label,
        ];
        for (const raw of candidates) {
            if (!raw || typeof raw !== 'string') continue;
            const cleaned = raw
                .replace(/\s+/g, ' ')
                .trim()
                .replace(/^プレビュー\s+/, '')
                .trim();
            if (!cleaned) continue;
            keys.add(cleaned);
            cleaned.split(',').map((s) => s.trim()).filter(Boolean).forEach((part) => keys.add(part));
        }
        return Array.from(keys);
    }

    async function _stjRemoveChoicesForDeletedCell(worldName, deletedUid, targetKeywords) {
        const lbe = window.LorebookExpansion;
        const keywordSet = new Set((targetKeywords || []).map((k) => String(k).trim()).filter(Boolean));
        const uidStr = deletedUid ? String(deletedUid).trim() : '';
        // 1. LEX / LorebookExpansion データ内の choices から削除対象キーワード・UID参照を除去
        if (lbe && worldName && typeof lbe.getDataFor === 'function' && typeof lbe.setDataFor === 'function') {
            try {
                const entries = await fetchWorldInfoEntries(worldName);
                const entryList = entries ? Object.values(entries) : [];
                for (const entry of entryList) {
                    const entryUid = String(entry?.uid ?? '').trim();
                    if (!entryUid) continue;
                    const currentData = lbe.getDataFor(worldName, entryUid, entry);
                    if (!currentData || typeof currentData !== 'object') continue;
                    let mutated = false;
                    const nextData = { ...currentData };
                    // 削除対象エントリ自身の choices を空にする
                    if (uidStr && entryUid === uidStr && Array.isArray(nextData.choices) && nextData.choices.length > 0) {
                        nextData.choices = [];
                        mutated = true;
                    }
                    // 他エントリの choices から削除対象キーワードまたは uid を参照している選択肢を除去
                    if (Array.isArray(nextData.choices) && nextData.choices.length > 0) {
                        const filtered = nextData.choices.filter((choice) => {
                            if (typeof choice === 'string') {
                                return !keywordSet.has(choice.trim());
                            }
                            if (choice && typeof choice === 'object') {
                                const cText = String(choice.text ?? choice.label ?? choice.choice ?? '').trim();
                                const cTarget = String(choice.targetUid ?? choice.uid ?? choice.target ?? '').trim();
                                if (cText && keywordSet.has(cText)) return false;
                                if (uidStr && cTarget && cTarget === uidStr) return false;
                            }
                            return true;
                        });
                        if (filtered.length !== nextData.choices.length) {
                            nextData.choices = filtered;
                            mutated = true;
                        }
                    }
                    if (mutated) {
                        lbe.setDataFor(worldName, entryUid, entry, nextData);
                    }
                }
                if (typeof lbe.saveSettings === 'function') {
                    await Promise.resolve(lbe.saveSettings()).catch(() => {});
                }
                lbe.clearWorldInfoEntriesCache?.(worldName);
            } catch (err) {
                console.warn('[STJ Branch] 選択肢データ削除エラー:', err);
            }

            // 削除済みエントリ自身のLEXレコードを明示的に消す
            try {
                if (uidStr) {
                    lbe.removeEntryData?.(worldName, uidStr);
                }
                for (const keyword of keywordSet) {
                    lbe.removeEntryData?.(worldName, keyword);
                }
                if (typeof lbe.saveSettings === 'function') {
                    await Promise.resolve(lbe.saveSettings()).catch(() => {});
                }
            } catch (error) {
                console.warn('[STJ Branch] 削除済みLEXレコード消去エラー:', error);
            }
        }
        // 2. DOM 上の選択肢入力欄・行からも一致するテキストを削除
        if (keywordSet.size > 0) {
            document.querySelectorAll('.lbe-choices-editor .lbe-choice-input').forEach((input) => {
                const val = String(input.value || '').trim();
                if (keywordSet.has(val)) {
                    const row = input.closest('.lbe-choice-row, .lbe-choice-item, .flex-container');
                    const removeBtn = row?.querySelector?.('.lbe-choice-remove, .lbe-choice-delete, button[title*="削除"]');
                    if (removeBtn && typeof removeBtn.click === 'function') {
                        removeBtn.click();
                    } else if (row) {
                        row.remove();
                    } else {
                        input.value = '';
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                        input.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
            });
        }
    }
    
    function cleanupBranchGuardForCell(identifiers) {
        if (!identifiers) return;
        const worldName =
            window.LorebookExpansion?.getChoicesWorldName?.() ||
            window.LorebookExpansion?.getCurrentWorldName?.() ||
            null;
        if (!worldName) return;
        const uid = identifiers?.uid;
        const targetKeywords = _stjCollectTargetKeywords(identifiers);
        const cleanedKeyword = targetKeywords[0] || '';
    
        if (uid) {
            window.__stjBranchNameGuard?.delete(
                `${worldName}::${String(uid)}`
            );
        }
        if (targetKeywords.length > 0) {
            for (const [key, guard] of window.__stjBranchNameGuard?.entries() || []) {
                if (
                    key.startsWith(`${worldName}::`) &&
                    targetKeywords.includes(String(guard?.name || '').trim())
                ) {
                    window.__stjBranchNameGuard.delete(key);
                }
            }
        }
        try {
            if (uid) {
                window.LorebookExpansion?.removeEntryData?.(
                    worldName,
                    String(uid)
                );
            }
            for (const kw of targetKeywords) {
                window.LorebookExpansion?.removeEntryData?.(worldName, kw);
            }
        } catch (error) {
            console.warn('[STJ Branch] LEX データ削除エラー:', error);
        }
        try {
            const ctx = window.SillyTavern?.getContext?.();
            const char =
                ctx?.characters?.[ctx?.characterId] ||
                ctx?.character;
            const ext = char?.data?.extensions?.image_display_extension;
            const bagState = char?.data?.extensions?.image_display_bag_state;
            let extChanged = false;
            if (ext && typeof ext === 'object' && targetKeywords.length > 0) {
                for (const key of targetKeywords) {
                    if (Object.prototype.hasOwnProperty.call(ext, key)) {
                        delete ext[key];
                        extChanged = true;
                    }
                }
            }
            if (bagState && typeof bagState === 'object' && targetKeywords.length > 0) {
                for (const kw of targetKeywords) {
                    const bagKey = `kw::${kw}`;
                    if (Object.prototype.hasOwnProperty.call(bagState, bagKey)) {
                        delete bagState[bagKey];
                    }
                }
            }
            if (extChanged) {
                    window.ImageDisplayTombstones?.markDeleted?.(char?.name, targetKeywords);
                    window.CharStore?.saveCharacterExtension?.(
                        'image_display_extension',
                        ext,
                        { immediate: true, replace: true, unsetKeys: targetKeywords }
                    );
                    window.dispatchEvent(
                        new CustomEvent('lbe-image-map-updated', {
                            detail: {
                                charName: char?.name,
                                imageMap: ext,
                            },
                        })
                    );
            }
        } catch (error) {
            console.warn('[STJ Branch] 画像マッピング削除エラー:', error);
        }
        void _stjRemoveChoicesForDeletedCell(worldName, uid, targetKeywords);
        console.log('[STJ Branch] 削除されたエントリの名前保護を解除しました');
    }
    
    async function purgeLbeDataForDeletedCell(worldName, identifiers) {
        if (!worldName) return false;

        const lbe = window.LorebookExpansion;
        if (!lbe?.removeEntryData) return false;

        const keys = new Set();

        const addKey = (value) => {
            const cleaned = String(value ?? '')
                .replace(/\s+/g, ' ')
                .trim()
                .replace(/^プレビュー\s+/, '')
                .trim();

            if (!cleaned) return;

            keys.add(cleaned);
            cleaned
                .split(',')
                .map((part) => part.trim())
                .filter(Boolean)
                .forEach((part) => keys.add(part));
        };

        addKey(identifiers?.uid);
        addKey(identifiers?.comment);
        addKey(identifiers?.keyword);
        addKey(identifiers?.label);

        for (const key of keys) {
            try {
                lbe.removeEntryData(worldName, key);
            } catch (error) {
                console.warn('[STJ Branch] LEX削除エラー:', key, error);
            }
        }

        try {
            if (typeof lbe.saveSettings === 'function') {
                await Promise.resolve(lbe.saveSettings()).catch(() => {});
            }
        } catch (_) { /* ignore */ }

        lbe.clearWorldInfoEntriesCache?.(worldName);
        return true;
    }

    async function deleteCellDirectly(cell) {
        console.log('[STJ Branch Debug] セル削除ボタンが押されました', cell);
        if (!cell) {
            console.warn('[STJ Branch Debug] 削除対象セルがありません');
            return false;
        }
        const label = getCellLabelForConfirm(cell);
        console.log('[STJ Branch Debug] 削除確認ダイアログを表示します', label);
        const confirmed = await showDeleteConfirmDialog(label);
        console.log('[STJ Branch Debug] 削除確認結果:', confirmed);
        if (!confirmed) {
            return false;
        }
        const identifiers = extractCellIdentifiers(cell);
        console.log('[STJ Branch Debug] 削除対象情報:', identifiers);

        const worldName =
            window.LorebookExpansion?.getChoicesWorldName?.() ||
            window.LorebookExpansion?.getCurrentWorldName?.() ||
            null;

        // ロアブック削除より先に、名前・UID・キーワード紐付けの
        // 選択肢データを削除する。
        try {
            await purgeLbeDataForDeletedCell(worldName, identifiers);
        } catch (error) {
            console.warn('[STJ Branch] 選択肢データ事前削除エラー:', error);
        }

        if (typeof window.STJDeleteCellDirectly === 'function') {
            await window.STJDeleteCellDirectly(cell, identifiers);
        }
        try {
            cleanupBranchGuardForCell(identifiers);
        } catch (error) {
            console.warn('[STJ Branch Debug] 名前保護解除エラー:', error);
        }
        if (cell.parentElement) {
            const parentContainer = cell.parentElement;
            cell.remove();
            parentContainer.dispatchEvent(
                new Event('change', { bubbles: true })
            );
        }
        return true;
    }

    function getBranchSourceInfo(cell) {
        const ds = cell?.dataset || {};
        const kwInput = cell?.querySelector?.('input[type="text"], textarea, .stj-keyword-text');
        const rawText = kwInput?.value ?? kwInput?.textContent ?? cell?.textContent ?? '';
        const cleanedLabel = String(rawText)
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^プレビュー\s+/, '')
            .trim();

        const lbeApi = window.LorebookExpansion || null;
        const worldName =
            (typeof lbeApi?.getChoicesWorldName === 'function' ? lbeApi.getChoicesWorldName() : null) ||
            (typeof lbeApi?.getCurrentWorldName === 'function' ? lbeApi.getCurrentWorldName() : null) ||
            ds.world ||
            null;

        return {
            sourceCell: cell,
            uid: ds.uid || ds.entryUid || ds.entryId || null,
            comment: ds.comment || null,
            keyword: ds.keyword || ds.cellKey || cleanedLabel || null,
            sourceLabel: cleanedLabel || null,
            worldName,
        };
    }

    function getCellSearchKeys(cell, sourceInfo) {
        const ds = cell?.dataset || {};
        const kwInput = cell?.querySelector?.('input[type="text"], textarea, .stj-keyword-text');
        const rawText = kwInput?.value ?? kwInput?.textContent ?? cell?.textContent ?? '';
        const cleaned = String(rawText)
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^プレビュー\s+/, '')
            .trim();

        return {
            uid: sourceInfo?.uid || ds.uid || ds.entryUid || ds.entryId || null,
            comment: sourceInfo?.comment || ds.comment || null,
            keyword: sourceInfo?.keyword || ds.keyword || ds.cellKey || null,
            label: sourceInfo?.sourceLabel || cleaned || null,
        };
    }

    function findChoiceAddButtonForCell(cell, sourceInfo) {
        const keys = getCellSearchKeys(cell, sourceInfo);

        const liveCells = Array.from(document.querySelectorAll(
            '.stj-keyword-item, .stj-standalone-cell-item, .stj-special-item'
        ));
        const matchedLiveCell =
            (cell && cell.isConnected ? cell : null) ||
            liveCells.find((el) => {
                const eds = el.dataset || {};
                const eUid = eds.uid || eds.entryUid || eds.entryId || null;
                const eComment = eds.comment || null;
                const eKw = eds.keyword || eds.cellKey || null;
                const eTxt = (el.textContent || '').replace(/\s+/g, ' ').trim().replace(/^プレビュー\s+/, '').trim();
                return (
                    (keys.uid && eUid && String(eUid) === String(keys.uid)) ||
                    (keys.comment && eComment === keys.comment) ||
                    (keys.keyword && (eKw === keys.keyword || eTxt.includes(keys.keyword))) ||
                    (keys.label && eTxt.includes(keys.label))
                );
            }) ||
            null;

        if (matchedLiveCell) {
            const insideBtn = matchedLiveCell.querySelector('.lbe-choice-add');
            if (insideBtn) return insideBtn;
        }

        const entries = Array.from(document.querySelectorAll(
            '#stj_cell_modal_entry_host .world_entry, #stj_cell_modal .world_entry, #world_popup .world_entry, .world_entry'
        ));
        for (const entryEl of entries) {
            const entryUid = entryEl.getAttribute('uid') || entryEl.dataset?.uid || null;
            const commentVal = (entryEl.querySelector('textarea[name="comment"], input[name="comment"]')?.value || '').trim();
            const keyVal = (entryEl.querySelector('textarea[name="key"], input[name="key"]')?.value || '').trim();

            const matched =
                (keys.uid && entryUid && String(entryUid) === String(keys.uid)) ||
                (keys.comment && commentVal === keys.comment.trim()) ||
                (keys.label && (commentVal === keys.label || keyVal.split(',').map((s) => s.trim()).includes(keys.label)));

            if (matched) {
                const btn = entryEl.querySelector('.lbe-choice-add');
                if (btn) return btn;
            }
        }

        const allBtns = Array.from(document.querySelectorAll('.lbe-choice-add'));
        for (const btn of allBtns) {
            const rect = btn.getBoundingClientRect();
            const cs = window.getComputedStyle(btn);
            if (rect.width > 0 && rect.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden') {
                return btn;
            }
        }
        return allBtns[0] || null;
    }

    let choiceAddCallSeq = 0;

    function triggerChoiceAddForCell(cell, text, sourceInfo, retryCount = 0) {
        const callId = ++choiceAddCallSeq;
        const btn = findChoiceAddButtonForCell(cell, sourceInfo);

        if (!btn) {
            if (retryCount < 8) {
                setTimeout(() => triggerChoiceAddForCell(cell, text, sourceInfo, retryCount + 1), 100);
                return true;
            }
            console.warn(`[STJ Branch Debug #${callId}] .lbe-choice-add ボタンが見つかりません`);
            return false;
        }

        const editor = btn.closest('.lbe-choices-editor') || null;
        const beforeInputs = editor ? editor.querySelectorAll('.lbe-choice-input').length : -1;

        try {
            btn.focus({ preventScroll: true });
        } catch (_) { /* ignore */ }

        try {
            btn.click();
        } catch (err) {
            console.warn(`[STJ Branch Debug #${callId}] btn.click() error:`, err);
            return false;
        }

        const applyTextToNewChoice = () => {
            const scope = btn.closest('.lbe-choices-editor, .lbe-section, .world_entry') || document;
            const inputs = Array.from(scope.querySelectorAll('.lbe-choice-input'));
            if (inputs.length <= beforeInputs && beforeInputs >= 0) return false;
            const targetInput = inputs[inputs.length - 1];
            if (!targetInput) return false;

            targetInput.value = text;
            targetInput.dispatchEvent(new Event('input', { bubbles: true }));
            targetInput.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        };

        if (!applyTextToNewChoice()) {
            requestAnimationFrame(() => {
                if (!applyTextToNewChoice()) {
                    setTimeout(() => applyTextToNewChoice(), 100);
                }
            });
        }

        return true;
    }

    function resolveCellUidAndMeta(cell) {
        const ds = cell?.dataset || {};
        const uidAttr =
            ds.uid ||
            ds.entryUid ||
            ds.entryId ||
            cell?.getAttribute?.('uid') ||
            cell?.getAttribute?.('data-uid') ||
            cell?.getAttribute?.('data-entry-uid') ||
            cell?.closest?.('[uid], [data-uid], [data-entry-uid]')?.getAttribute?.('uid') ||
            cell?.closest?.('[uid], [data-uid], [data-entry-uid]')?.getAttribute?.('data-uid') ||
            cell?.closest?.('[uid], [data-uid], [data-entry-uid]')?.getAttribute?.('data-entry-uid') ||
            null;

        const kwInput = cell?.querySelector?.('input[type="text"], textarea, .stj-keyword-text');
        const rawText = kwInput?.value ?? kwInput?.textContent ?? cell?.textContent ?? '';
        const cleanedLabel = String(rawText)
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^プレビュー\s+/, '')
            .trim();

        return {
            uid: uidAttr ? String(uidAttr).trim() : null,
            comment: ds.comment || null,
            keyword: ds.keyword || ds.cellKey || cleanedLabel || null,
            label: cleanedLabel || null,
        };
    }

    async function waitForNewLorebookEntry(beforeCount, timeoutMs = 10000) {
        const startedAt = Date.now();
    
        while (Date.now() - startedAt < timeoutMs) {
            const currentCount = document.querySelectorAll(
                '#world_popup .world_entry[uid]'
            ).length;
    
            if (currentCount > beforeCount) {
                await new Promise((resolve) => setTimeout(resolve, 250));
                return true;
            }
    
            await new Promise((resolve) => setTimeout(resolve, 150));
        }
    
        return false;
    }
    
    async function applyNameToLatestCreatedEntry(rawName, sourceInfo) {
        const name = String(rawName ?? '').trim();
    
        if (!name) {
            return false;
        }
    
        const worldName =
            sourceInfo?.worldName ||
            window.LorebookExpansion?.getChoicesWorldName?.() ||
            window.LorebookExpansion?.getCurrentWorldName?.() ||
            null;
    
        const entries = await getLatestWorldInfoEntries(worldName);
    
        if (!entries) {
            console.warn('[STJ Branch] 新規エントリ適用用のロアブック取得に失敗しました');
            return false;
        }
    
        const latestEntry = findLatestCreatedEntry(entries, name);
    
        if (!latestEntry) {
            console.warn('[STJ Branch] 新規作成エントリを特定できませんでした');
            return false;
        }
    
        const uid = String(
            latestEntry.uid ??
            latestEntry.id ??
            Object.keys(entries).find((key) => entries[key] === latestEntry) ??
            ''
        ).trim();
    
        if (!uid) {
            console.warn('[STJ Branch] 新規作成エントリの UID が取得できませんでした');
            return false;
        }
    
        await applyNameAndKeyToNewEntry(worldName, uid, null, name);
    
        await persistWorldInfo(worldName);
    
        window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
    
        return true;
    }
    
    async function getLatestWorldInfoEntries(worldName) {
        if (!worldName) return null;
    
        const ctx = window.SillyTavern?.getContext?.();
        const headers =
            typeof ctx?.getRequestHeaders === 'function'
                ? ctx.getRequestHeaders()
                : { 'Content-Type': 'application/json' };
    
        try {
            const response = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name: worldName }),
                cache: 'no-store',
            });
    
            if (response.ok) {
                const data = await response.json();
    
                if (data?.entries && Object.keys(data.entries).length > 0) {
                    return data.entries;
                }
            }
        } catch (error) {
            console.warn('[STJ Branch] ロアブック取得エラー:', error);
        }
    
        return (
            window.world_info?.[worldName]?.entries ||
            ctx?.world_info?.[worldName]?.entries ||
            null
        );
    }
    
    function findLatestCreatedEntry(entries, name) {
        const normalizedTarget = normalizeBranchEntryName(name);
        const list = Array.isArray(entries) ? entries : Object.values(entries);
    
        const candidates = list
            .filter((entry) => {
                const comment = String(entry?.comment ?? '').trim();
                const keys = Array.isArray(entry?.key)
                    ? entry.key
                    : Array.isArray(entry?.keys)
                        ? entry.keys
                        : [];
    
                return (
                    normalizeBranchEntryName(comment) === normalizedTarget ||
                    keys.some(
                        (key) =>
                            normalizeBranchEntryName(String(key ?? '')) ===
                            normalizedTarget
                    )
                );
            })
            .sort((a, b) => Number(b?.uid ?? 0) - Number(a?.uid ?? 0));
    
        return candidates[0] || null;
    }
    
    function normalizeBranchEntryName(value) {
        return String(value ?? '')
            .normalize('NFKC')
            .replace(/\s+/g, ' ')
            .trim();
    }
    
    async function persistWorldInfo(worldName) {
        const ctx = window.SillyTavern?.getContext?.();
    
        try {
            if (typeof window.saveWorldInfo === 'function') {
                await window.saveWorldInfo(worldName, null, true);
                return;
            }
    
            if (typeof ctx?.saveWorldInfo === 'function') {
                await ctx.saveWorldInfo(worldName);
                return;
            }
    
            const mod = await window.LorebookExpansion?.getWorldInfoModule?.();
    
            if (mod?.saveWorldInfo) {
                await mod.saveWorldInfo(worldName, true);
            }
        } catch (error) {
            console.warn('[STJ Branch] ロアブック保存エラー:', error);
        }
    }
        
    async function createEmptyLorebookEntry(sourceInfo) {
        if (window.__stjCreatingNewEntry) return false;

        const branchText = String(
            sourceInfo?.pendingText || window.__stjPendingNewEntryName || ''
        ).trim();
        if (!branchText) return false;

        const worldName = await resolveBranchWorldName(sourceInfo);
        if (!worldName) return false;

        window.__stjCreatingNewEntry = true;

        try {
            const entries = await fetchWorldInfoEntries(worldName);
            if (!entries || typeof entries !== 'object') return false;

            const normalizedTarget = normalizeBranchEntryName(branchText);
            const existingEntry = Object.values(entries).find((entry) => {
                if (!entry || typeof entry !== 'object') return false;
                if (normalizeBranchEntryName(entry.comment) === normalizedTarget) return true;
                const keys = Array.isArray(entry.key)
                    ? entry.key
                    : Array.isArray(entry.keys) ? entry.keys : [];
                return keys.some(
                    (key) => normalizeBranchEntryName(String(key ?? '')) === normalizedTarget
                );
            });

            if (existingEntry) {
                const existingUid = String(
                    existingEntry.uid ??
                    Object.keys(entries).find((key) => entries[key] === existingEntry) ??
                    ''
                ).trim();
                if (existingUid) return existingUid;
            }

            const sourceUid = String(sourceInfo?.uid ?? '').trim();
            const sourceEntry = sourceUid
                ? Object.values(entries).find(
                    (entry) => String(entry?.uid ?? '') === sourceUid
                ) || null
                : null;

            const template = sourceEntry ? JSON.parse(JSON.stringify(sourceEntry)) : {};
            const nextUid = Object.values(entries).reduce(
                (max, entry) => Math.max(max, Number(entry?.uid) || 0),
                0
            ) + 1;

            entries[nextUid] = {
                ...template,
                uid: nextUid,
                key: branchText.split(',').map((x) => x.trim()).filter(Boolean),
                keysecondary: [],
                comment: branchText,
                content: '',
                constant: false,
                vectorized: false,
                selective: true,
                selectiveLogic: 0,
                addMemo: false,
                order: 100,
                position: 4,
                depth: 0,
                role: 0,
                disable: false,
                excludeRecursion: false,
                preventRecursion: false,
                delayUntilRecursion: false,
                probability: 100,
                useProbability: true,
                group: '',
                groupOverride: false,
                groupWeight: 100,
                scanDepth: null,
                caseSensitive: null,
                matchWholeWords: null,
                useGroupScoring: null,
                automationId: '',
                sticky: 0,
                cooldown: 0,
                delay: 0,
                displayIndex: nextUid,
                extensions: {},
            };

            const saved = await saveWorldInfoEntries(worldName, entries);
            if (!saved) return false;

            await forceSyncStWorldInfoCache(worldName);
            console.log(`[STJ Branch] 新規エントリを直接作成: uid=${nextUid}, name="${branchText}"`);
            return String(nextUid);
        } catch (error) {
            console.warn('[STJ Branch] 新規エントリ直接作成エラー:', error);
            return false;
        } finally {
            setTimeout(() => { window.__stjCreatingNewEntry = false; }, 500);
        }
    }

    async function resolveBranchWorldName(sourceInfo) {
        return (
            sourceInfo?.worldName ||
            window.LorebookExpansion?.getChoicesWorldName?.() ||
            window.LorebookExpansion?.getCurrentWorldName?.() ||
            null
        );
    }

    async function fetchWorldInfoEntries(worldName) {
        if (!worldName) return null;
    
        const ctx = window.SillyTavern?.getContext?.();
        const headers =
            typeof ctx?.getRequestHeaders === 'function'
                ? ctx.getRequestHeaders()
                : { 'Content-Type': 'application/json' };
    
        try {
            const response = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers,
                body: JSON.stringify({ name: worldName }),
                cache: 'no-store',
            });
    
            if (!response.ok) return null;
    
            const data = await response.json();
            return data?.entries || null;
        } catch (error) {
            console.warn('[STJ Branch] ロアブック取得エラー:', error);
            return null;
        }
    }

    async function waitForCreatedEntryUid(worldName, beforeUids, timeoutMs) {
        const startedAt = Date.now();
    
        while (Date.now() - startedAt < timeoutMs) {
            const entries = await fetchWorldInfoEntries(worldName);
    
            if (entries) {
                for (const entry of Object.values(entries)) {
                    const uid = String(entry?.uid ?? '');
    
                    if (uid && !beforeUids.has(uid)) {
                        return uid;
                    }
                }
            }
    
            await wait(250);
        }
    
        return null;
    }

    async function forceSyncStWorldInfoCache(worldName) {
        try {
            if (typeof window.STJEditor?.forceSyncCache === 'function') {
                await window.STJEditor.forceSyncCache(worldName);
            }
    
            const ctx = window.SillyTavern?.getContext?.();
    
            if (ctx?.eventSource && ctx?.eventTypes?.WORLDINFO_UPDATED) {
                ctx.eventSource.emit(
                    ctx.eventTypes.WORLDINFO_UPDATED,
                    worldName,
                    null
                );
            }
    
            window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
    
            return true;
        } catch (error) {
            console.warn('[STJ Branch] ST キャッシュ同期エラー:', error);
            return false;
        }
    }
    
    async function waitForEntryName(worldName, uid, expectedName, timeoutMs = 3000) {
        const startedAt = Date.now();
    
        while (Date.now() - startedAt < timeoutMs) {
            const entries = await fetchWorldInfoEntries(worldName);
            const entry = Object.values(entries || {}).find(
                (item) => String(item?.uid ?? '') === String(uid)
            );
    
            if (
                entry &&
                String(entry.comment ?? '').trim() === expectedName &&
                (entry.key || []).some(
                    (key) => String(key ?? '').trim() === expectedName
                )
            ) {
                return true;
            }
    
            await wait(200);
        }
    
        return false;
    }
    
    function scheduleBranchNameGuard(worldName, uid, expectedName) {
        const delays = [300, 800, 1500, 2500, 4000];
    
        for (const delay of delays) {
            setTimeout(async () => {
                try {
                    const entries = await fetchWorldInfoEntries(worldName);
                    const entry = Object.values(entries || {}).find(
                        (item) => String(item?.uid ?? '') === String(uid)
                    );
    
                    if (!entry) return;
    
                    const currentName = String(entry.comment ?? '').trim();
    
                    if (currentName === expectedName) {
                        return;
                    }
    
                    console.warn(
                        `[STJ Branch] エントリ名が ${currentName} へ戻ったため再適用します: uid=${uid}`
                    );
    
                    entry.comment = expectedName;
                    entry.key = expectedName
                        .split(',')
                        .map((part) => part.trim())
                        .filter(Boolean);
    
                    await saveWorldInfoEntries(worldName, entries);
                    await forceSyncStWorldInfoCache(worldName);
                } catch (error) {
                    console.warn('[STJ Branch] 名前ガードエラー:', error);
                }
            }, delay);
        }
    }
    
    async function renameCreatedEntry(worldName, uid, branchText) {
        if (!worldName || !uid || !branchText) {
            return false;
        }
    
        const expectedName = String(branchText).trim();
    
        for (let attempt = 1; attempt <= 5; attempt++) {
            const entries = await fetchWorldInfoEntries(worldName);
    
            if (!entries) {
                console.warn('[STJ Branch] 名前変更用ロアブック取得に失敗しました');
                await wait(400);
                continue;
            }
    
            let targetKey = null;
            let targetEntry = null;
    
            for (const [key, entry] of Object.entries(entries)) {
                if (String(entry?.uid ?? '') === String(uid)) {
                    targetKey = key;
                    targetEntry = entry;
                    break;
                }
            }
    
            if (!targetEntry) {
                console.warn('[STJ Branch] 名前変更対象エントリが見つかりません:', uid);
                await wait(400);
                continue;
            }
    
            targetEntry.comment = expectedName;
            targetEntry.key = expectedName
                .split(',')
                .map((part) => part.trim())
                .filter(Boolean);
    
            const saved = await saveWorldInfoEntries(worldName, entries);
            
            if (!saved) {
                console.warn('[STJ Branch] 名前変更の保存に失敗しました');
                return false;
            }
            
            registerBranchNameGuard(worldName, uid, expectedName);
            
            try {
                if (typeof window.STJEditor?.forceSyncCache === 'function') {
                    await window.STJEditor.forceSyncCache(worldName);
                }
            } catch (error) {
                console.warn('[STJ Branch] STキャッシュ同期エラー:', error);
            }
            
            console.log(
                `[STJ Branch] 新規エントリ名を適用: uid=${uid}, name="${expectedName}"`
            );
            
            return true;
    
            console.warn(
                `[STJ Branch] 名前変更が反映されませんでした (${attempt}/5): uid=${uid}`
            );
    
            await wait(500);
        }
    
        return false;
    }
    
    async function saveWorldInfoEntries(worldName, entries) {
        if (!worldName || !entries || typeof entries !== 'object') return false;

        const worldData = { entries };
        const ctx = window.SillyTavern?.getContext?.();

        try {
            const mod = await window.LorebookExpansion?.getWorldInfoModule?.();

            if (typeof mod?.saveWorldInfo === 'function') {
                await mod.saveWorldInfo(worldName, worldData, true);
            } else if (typeof ctx?.saveWorldInfo === 'function') {
                await ctx.saveWorldInfo(worldName, worldData, true);
            } else {
                const headers =
                    typeof ctx?.getRequestHeaders === 'function'
                        ? ctx.getRequestHeaders()
                        : { 'Content-Type': 'application/json' };

                const response = await fetch('/api/worldinfo/edit', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ name: worldName, data: worldData }),
                });

                if (!response.ok) {
                    console.warn('[STJ Branch] worldinfo/edit HTTP', response.status);
                    return false;
                }
            }

            try {
                if (typeof mod?.reloadEditor === 'function') {
                    await mod.reloadEditor(worldName);
                } else if (typeof mod?.reloadWorldInfoEditor === 'function') {
                    await mod.reloadWorldInfoEditor(worldName);
                } else if (typeof ctx?.reloadEditor === 'function') {
                    await ctx.reloadEditor(worldName);
                } else if (typeof ctx?.reloadWorldInfoEditor === 'function') {
                    await ctx.reloadWorldInfoEditor(worldName);
                }
            } catch (reloadError) {
                console.warn('[STJ Branch] エディタ再読み込みエラー:', reloadError);
            }

            window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
            return true;
        } catch (error) {
            console.warn('[STJ Branch] ロアブック保存エラー:', error);
            return false;
        }
    }

    let isApplyingBranchDraft = false;
    
    async function appendChoiceToLorebookData(text, sourceInfo) {
        const lbe = window.LorebookExpansion;
    
        if (!lbe || typeof lbe.getDataFor !== 'function' || typeof lbe.setDataFor !== 'function') {
            console.warn('[STJ Branch] LorebookExpansion API が利用できません');
            return false;
        }
    
        const cleanText = String(text ?? '').trim();
        if (!cleanText) return false;
    
        const worldName = await resolveBranchWorldName(sourceInfo);
        const sourceUid = String(sourceInfo?.uid ?? '').trim();
    
        if (!worldName || !sourceUid) {
            console.warn('[STJ Branch] 元セルの worldName または uid が不明です');
            return false;
        }
    
        const entries = await fetchWorldInfoEntries(worldName);
    
        if (!entries) {
            console.warn('[STJ Branch] 選択肢追加用ロアブック取得に失敗しました');
            return false;
        }
    
        let sourceEntry = null;
    
        for (const entry of Object.values(entries)) {
            if (String(entry?.uid ?? '') === sourceUid) {
                sourceEntry = entry;
                break;
            }
        }
    
        if (!sourceEntry) {
            console.warn('[STJ Branch] 元セルのロアブックエントリが見つかりません:', sourceUid);
            return false;
        }
    
        const currentData = lbe.getDataFor(worldName, sourceUid, sourceEntry) || {};
        const nextChoices = Array.isArray(currentData.choices)
            ? [...currentData.choices]
            : [];
    
        if (!nextChoices.includes(cleanText)) {
            nextChoices.push(cleanText);
        }
    
        const nextData = {
            ...currentData,
            choices: nextChoices,
        };
        if (nextData.choiceManager && Array.isArray(nextData.choiceManager.rules)) {
            if (!Array.isArray(currentData.choices) || currentData.choices.length === 0) nextData.choiceManager.rules = [];
            while (nextData.choiceManager.rules.length < nextChoices.length) {
                const index = nextData.choiceManager.rules.length;
                nextData.choiceManager.rules.push({ choiceIndex: index, mode: 'manual', conditions: [] });
            }
        }

        lbe.setDataFor(worldName, sourceUid, sourceEntry, nextData);
    
        if (typeof lbe.saveSettings === 'function') {
            await Promise.resolve(lbe.saveSettings()).catch(() => {});
        } else {
            const ctx = window.SillyTavern?.getContext?.();
    
            if (typeof ctx?.saveSettingsDebounced === 'function') {
                ctx.saveSettingsDebounced();
            }
        }
    
        lbe.clearWorldInfoEntriesCache?.(worldName);
    
        console.log(
            `[STJ Branch] 選択肢を LEX データへ追加: uid=${sourceUid}, text="${cleanText}"`
        );
    
        return true;
    }

    async function storePendingBranchDraft(text, sourceInfo) {
        if (isApplyingBranchDraft) {
            console.warn('[STJ Branch] 二重実行を防止しました');
            return;
        }
    
        isApplyingBranchDraft = true;
    
        try {
            const cleanText = String(text ?? '').trim();
    
            if (!cleanText) return;
            if (typeof window.startStjBranchProcessLock === 'function') {
                window.startStjBranchProcessLock();
            } else if (typeof window.showStjProcessLockOverlay === 'function') {
                window.showStjProcessLockOverlay('分岐エントリ作成・ツリー反映中…');
            }
    
            setPendingNewEntryName(cleanText);
    
            const draft = {
                text: cleanText,
                createdAt: Date.now(),
                source: sourceInfo,
            };
    
            pendingBranchDraft = draft;
            window.STJPendingBranchDraft = draft;
    
            const createdUid = await createEmptyLorebookEntry({
                ...sourceInfo,
                pendingText: cleanText,
            });

            if (!createdUid) {
                console.warn('[STJ Branch] 新規エントリ作成に失敗したため選択肢追加を中止します');
                return;
            }

            const choiceAdded = await appendChoiceToLorebookData(cleanText, sourceInfo);

            if (!choiceAdded) {
                triggerChoiceAddForCell(sourceInfo?.sourceCell, cleanText, sourceInfo);
            }

            const worldName =
                sourceInfo?.worldName ||
                window.LorebookExpansion?.getChoicesWorldName?.() ||
                window.LorebookExpansion?.getCurrentWorldName?.() ||
                null;
    
            await refreshStjEditorAfterBranch(worldName);
     
            window.dispatchEvent(
                new CustomEvent('stj-cell-menu-branch-confirmed', {
                    detail: {
                        ...draft,
                        createdUid,
                    },
                })
            );

            await wait(2600);
        } finally {
            if (typeof window.stopStjBranchProcessLock === 'function') {
                window.stopStjBranchProcessLock();
            } else if (typeof window.hideStjProcessLockOverlay === 'function') {
                window.hideStjProcessLockOverlay();
            }
            setTimeout(() => {
                isApplyingBranchDraft = false;
            }, 300);
        }
    }

    function openBranchInputDialog(cell) {
        if (isAnyCellModalOpen()) return;

        const existing = document.getElementById(BRANCH_DIALOG_ID);
        if (existing) existing.remove();

        const sourceInfo = getBranchSourceInfo(cell);

        const backdrop = document.createElement('div');
        backdrop.id = BRANCH_DIALOG_ID;
        backdrop.style.cssText = [
            'position: fixed',
            'inset: 0',
            'z-index: 40000',
            'display: flex',
            'align-items: center',
            'justify-content: center',
            'background: rgba(0, 0, 0, 0.72)',
            'padding: 16px',
        ].join(';');

        const box = document.createElement('div');
        box.style.cssText = [
            'min-width: 360px',
            'max-width: 620px',
            'width: 100%',
            'padding: 24px 28px',
            'background: #1a202c',
            'color: #ffffff',
            'border: 2px solid #63b3ed',
            'border-radius: 10px',
            'box-shadow: 0 16px 48px rgba(0, 0, 0, 0.85)',
            'display: flex',
            'flex-direction: column',
            'gap: 14px',
        ].join(';');

        const titleEl = document.createElement('div');
        titleEl.textContent = '分岐テキスト入力';
        titleEl.style.cssText = [
            'font-size: calc(var(--exp-scale, 1) * 20px)',
            'font-weight: 800',
            'color: #ebf8ff',
        ].join(';');

        const inputEl = document.createElement('input');
        inputEl.type = 'text';
        inputEl.placeholder = '分岐テキストを入力してください';
        inputEl.value = '';
        inputEl.style.cssText = [
            'width: 100%',
            'box-sizing: border-box',
            'padding: 10px 12px',
            'font-size: calc(var(--exp-scale, 1) * 18px)',
            'font-weight: 600',
            'color: #ffffff',
            'background: #2d3748',
            'border: 2px solid #90cdf4',
            'border-radius: 6px',
            'outline: none',
        ].join(';');

        const errorMsgEl = document.createElement('div');
        errorMsgEl.style.cssText = [
            'display: none',
            'font-size: calc(var(--exp-scale, 1) * 15px)',
            'font-weight: 800',
            'color: #feb2b2',
            'background: rgba(155, 44, 44, 0.35)',
            'border: 1px solid #fc8181',
            'border-radius: 6px',
            'padding: 6px 10px',
        ].join(';');

        const confirmTextEl = document.createElement('div');
        confirmTextEl.textContent = 'このテキストで新規選択肢エントリを追加しますか？';
        confirmTextEl.style.cssText = [
            'font-size: calc(var(--exp-scale, 1) * 18px)',
            'font-weight: 800',
            'line-height: 1.4',
            'color: #fff5f5',
            'text-align: center',
            'margin-top: 4px',
        ].join(';');

        const btnRow = document.createElement('div');
        btnRow.style.cssText = [
            'display: flex',
            'justify-content: center',
            'gap: 16px',
            'margin-top: 6px',
        ].join(';');

        const yesBtn = document.createElement('button');
        yesBtn.type = 'button';
        yesBtn.textContent = 'はい';
        yesBtn.style.cssText = [
            'padding: 10px 28px',
            'font-size: calc(var(--exp-scale, 1) * 18px)',
            'font-weight: 900',
            'background: #2b6cb0',
            'color: #ffffff',
            'border: 2px solid #90cdf4',
            'border-radius: 6px',
            'cursor: pointer',
        ].join(';');

        const noBtn = document.createElement('button');
        noBtn.type = 'button';
        noBtn.textContent = 'いいえ';
        noBtn.style.cssText = [
            'padding: 10px 24px',
            'font-size: calc(var(--exp-scale, 1) * 16px)',
            'font-weight: 700',
            'background: #4a5568',
            'color: #edf2f7',
            'border: 1px solid #a0aec0',
            'border-radius: 6px',
            'cursor: pointer',
        ].join(';');

        const closeDialog = () => {
            window.removeEventListener('keydown', onKeyDown, true);
            backdrop.remove();
        };

        const handleYes = () => {
            const text = inputEl.value.trim();
            if (!text) {
                errorMsgEl.textContent = 'テキストが空白です';
                errorMsgEl.style.display = 'block';
                inputEl.focus();
                return;
            }

            errorMsgEl.style.display = 'none';
            if (typeof window.startStjBranchProcessLock === 'function') {
                window.startStjBranchProcessLock();
            } else if (typeof window.showStjProcessLockOverlay === 'function') {
                window.showStjProcessLockOverlay('分岐エントリ作成・ツリー反映中…');
            }
            storePendingBranchDraft(text, sourceInfo);
            closeDialog();
        };

        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeDialog();
            } else if (e.key === 'Enter' && document.activeElement === inputEl) {
                e.preventDefault();
                e.stopPropagation();
                handleYes();
            }
        };

        inputEl.addEventListener('input', () => {
            if (errorMsgEl.style.display !== 'none' && inputEl.value.trim()) {
                errorMsgEl.style.display = 'none';
            }
        });

        yesBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleYes();
        });

        noBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            closeDialog();
        });

        backdrop.addEventListener('pointerdown', (e) => {
            if (e.target === backdrop) {
                e.stopPropagation();
                closeDialog();
            }
        });

        window.addEventListener('keydown', onKeyDown, true);

        btnRow.appendChild(yesBtn);
        btnRow.appendChild(noBtn);
        box.appendChild(titleEl);
        box.appendChild(inputEl);
        box.appendChild(errorMsgEl);
        box.appendChild(confirmTextEl);
        box.appendChild(btnRow);
        backdrop.appendChild(box);
        document.body.appendChild(backdrop);

        inputEl.focus();
    }

    function injectMenuStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${MENU_ID} {
                position: fixed;
                z-index: 35000;
                display: none;
                flex-direction: row;
                align-items: center;
                gap: 0;
                padding: 0;
                background: transparent;
                border: none;
                box-shadow: none;
                user-select: none;
                -webkit-user-select: none;
            }
            #${MENU_ID}.visible {
                display: inline-flex;
            }
            #${MENU_ID} .stj-cell-ctx-spacer {
                width: ${CENTER_GAP_PX}px;
                height: 1px;
                flex: 0 0 ${CENTER_GAP_PX}px;
                pointer-events: none;
            }
            #${MENU_ID} .stj-cell-ctx-btn {
                padding: calc(var(--exp-scale, 1) * 6px) calc(var(--exp-scale, 1) * 12px);
                font-size: calc(var(--exp-scale, 1) * 13px);
                font-weight: bold;
                border-radius: calc(var(--exp-scale, 1) * 4px);
                border: 1px solid #cbd5e0;
                cursor: pointer;
                white-space: nowrap;
                box-shadow: 0 8px 24px rgba(0, 0, 0, 0.75);
                transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
            }
            #${MENU_ID} .stj-cell-ctx-btn[data-action="delete"] {
                background: #9b2c2c;
                color: #ffffff;
                border-color: #feb2b2;
            }
            #${MENU_ID} .stj-cell-ctx-btn[data-action="delete"]:hover {
                background: #e53e3e;
                border-color: #ffffff;
            }
            #${MENU_ID} .stj-cell-ctx-btn[data-action="branch"] {
                background: #2b6cb0;
                color: #ffffff;
                border-color: #90cdf4;
            }
            #${MENU_ID} .stj-cell-ctx-btn[data-action="branch"]:hover {
                background: #3182ce;
                border-color: #ffffff;
            }
        `;
        document.head.appendChild(style);
    }

    function ensureMenuElement() {
        injectMenuStyles();
        let menu = document.getElementById(MENU_ID);
        if (menu) return menu;

        menu = document.createElement('div');
        menu.id = MENU_ID;
        menu.setAttribute('role', 'menu');
        menu.innerHTML = `
            <button type="button" class="stj-cell-ctx-btn" data-action="delete">セル削除</button>
            <span class="stj-cell-ctx-spacer" aria-hidden="true"></span>
            <button type="button" class="stj-cell-ctx-btn" data-action="branch">分岐追加</button>
        `;

        menu.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
        });

        menu.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();

            if (isAnyCellModalOpen()) {
                hideMenu();
                return;
            }

            const btn = e.target.closest('.stj-cell-ctx-btn');
            if (!btn) return;

            const action = btn.dataset.action;
            const targetCell = currentTargetCell;
            hideMenu();

            if (!targetCell) return;

            if (action === 'delete') {
                void deleteCellDirectly(targetCell);
                return;
            }

            if (action === 'branch') {
                openBranchInputDialog(targetCell);
            }
        });

        document.body.appendChild(menu);
        return menu;
    }

    function hideMenu() {
        const menu = document.getElementById(MENU_ID);
        if (menu) {
            menu.classList.remove('visible');
        }
        currentTargetCell = null;
    }

    function showMenuAt(clientX, clientY, cell) {
        if (isAnyCellModalOpen()) {
            hideMenu();
            return;
        }

        const menu = ensureMenuElement();
        currentTargetCell = cell;

        menu.style.left = '0px';
        menu.style.top = '0px';
        menu.classList.add('visible');

        const rect = menu.getBoundingClientRect();
        const spacer = menu.querySelector('.stj-cell-ctx-spacer');
        const spacerRect = spacer ? spacer.getBoundingClientRect() : null;

        const spacerCenterOffsetX = spacerRect
            ? (spacerRect.left + spacerRect.width / 2) - rect.left
            : rect.width / 2;

        const pad = 8;
        let left = clientX - spacerCenterOffsetX;
        let top = clientY - rect.height / 2;

        left = Math.min(Math.max(pad, left), Math.max(pad, window.innerWidth - rect.width - pad));
        top = Math.min(Math.max(pad, top), Math.max(pad, window.innerHeight - rect.height - pad));

        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
    }

    function resolveTargetCell(target) {
        if (!target || typeof target.closest !== 'function') return null;
        if (isAnyCellModalOpen()) return null;

        const exportModal = document.getElementById('stj_export_modal');
        if (!exportModal || exportModal.style.display === 'none') return null;
        if (!exportModal.contains(target)) return null;

        return target.closest('.stj-keyword-item, .stj-standalone-cell-item, .stj-special-item');
    }

    document.addEventListener('contextmenu', (e) => {
        if (isAnyCellModalOpen()) {
            hideMenu();
            return;
        }
        const cell = resolveTargetCell(e.target);
        if (!cell) {
            hideMenu();
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        showMenuAt(e.clientX, e.clientY, cell);
    }, true);

    document.addEventListener('pointerdown', (e) => {
        const menu = document.getElementById(MENU_ID);
        if (!menu || !menu.classList.contains('visible')) return;
        if (menu.contains(e.target)) return;
        hideMenu();
    }, true);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            hideMenu();
        }
    }, true);

    window.addEventListener('resize', hideMenu);

    async function refreshStjEditorAfterBranch(worldName) {
        try {
            if (!worldName) {
                worldName =
                    window.LorebookExpansion?.getChoicesWorldName?.() ||
                    window.LorebookExpansion?.getCurrentWorldName?.() ||
                    null;
            }
    
            if (!worldName) {
                console.warn('[STJ Branch] editor refresh skipped: no world name');
                return false;
            }
    
            window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
    
            if (typeof window.STJEditor?.forceSyncCache === 'function') {
                await window.STJEditor.forceSyncCache(worldName);
            }
    
            const charName =
                document.getElementById('stjcharnamedisplay')?.textContent?.trim() ||
                window.STJEditor?.detectCharacterNameFromDOM?.() ||
                null;
    
            if (charName && typeof window.STJEditor?.syncEditorWithLatestLorebook === 'function') {
                await window.STJEditor.syncEditorWithLatestLorebook(charName);
            }
    
            if (typeof window.STJEditor?.runLiveTest === 'function') {
                window.STJEditor.runLiveTest();
            }
    
            if (typeof window.STJEditor?.stjScheduleTreeLayout === 'function') {
                window.STJEditor.stjScheduleTreeLayout();
            }
    
            console.log('[STJ Branch] JSON editor refreshed after branch creation');

            for (const delay of [500, 1500, 2500]) {
                setTimeout(async () => {
                    try {
                        await forceSyncStWorldInfoCache(worldName);
            
                        const charName =
                            document.getElementById('stjcharnamedisplay')?.textContent?.trim() ||
                            window.STJEditor?.detectCharacterNameFromDOM?.() ||
                            null;
            
                        if (charName && typeof window.STJEditor?.syncEditorWithLatestLorebook === 'function') {
                            await window.STJEditor.syncEditorWithLatestLorebook(charName);
                        }
            
                        if (typeof window.STJEditor?.runLiveTest === 'function') {
                            window.STJEditor.runLiveTest();
                        }
            
                        if (typeof window.STJEditor?.stjScheduleTreeLayout === 'function') {
                            window.STJEditor.stjScheduleTreeLayout();
                        }
                    } catch (error) {
                        console.warn('[STJ Branch] 遅延 editor refresh error:', error);
                    }
                }, delay);
            }
            
            return true;
        } catch (error) {
            console.warn('[STJ Branch] JSON editor refresh failed:', error);
            return false;
        }
    }

    function installBranchNameEditInterceptor() {
        if (window.__stjBranchNameEditInterceptorInstalled) {
            return;
        }
    
        window.__stjBranchNameEditInterceptorInstalled = true;
    
        const originalFetch = window.fetch;
    
        window.fetch = async function (url, options = {}) {
            try {
                const requestUrl = String(url || '');
    
                if (
                    requestUrl.includes('/api/worldinfo/edit') &&
                    options?.method?.toUpperCase() === 'POST' &&
                    typeof options?.body === 'string'
                ) {
                    const parsed = JSON.parse(options.body);
                    const worldName = parsed?.name;
                    const entries = parsed?.data?.entries;
    
                    if (worldName && entries && typeof entries === 'object') {
                        let changed = false;
    
                        for (const entry of Object.values(entries)) {
                            const uid = String(entry?.uid ?? '');
                        
                            if (!uid) continue;
                        
                            const guardKey = `${worldName}::${uid}`;
                            const guard = window.__stjBranchNameGuard.get(guardKey);
                        
                            if (!guard) continue;
                        
                            if (Date.now() - guard.registeredAt > 60000) {
                                window.__stjBranchNameGuard.delete(guardKey);
                                continue;
                            }
                        
                            const expectedName = guard.name;
                            const currentName = String(entry?.comment ?? '').trim();
                        
                            const isFreshAutoName =
                                !currentName ||
                                /^new_\d+$/.test(currentName);
                        
                            const isAlreadyCorrect = currentName === expectedName;
                        
                            if (!isFreshAutoName && !isAlreadyCorrect) {
                                continue;
                            }
                        
                            if (!isAlreadyCorrect) {
                                entry.comment = expectedName;
                                entry.key = expectedName
                                    .split(',')
                                    .map((part) => part.trim())
                                    .filter(Boolean);
                                changed = true;
                            }
                        }
    
                        if (changed) {
                            console.log(
                                '[STJ Branch] 保存前に分岐エントリ名を保護しました'
                            );
    
                            options.body = JSON.stringify(parsed);
                        }
                    }
                }
            } catch (error) {
                console.warn('[STJ Branch] 名前保護インターセプターエラー:', error);
            }
    
            return originalFetch.call(this, url, options);
        };
    }
    
    function registerBranchNameGuard(worldName, uid, expectedName) {
        if (!worldName || !uid || !expectedName) return;
    
        const key = `${worldName}::${String(uid)}`;
    
        window.__stjBranchNameGuard.set(key, {
            name: String(expectedName).trim(),
            registeredAt: Date.now(),
        });
    
        console.log(
            `[STJ Branch] 名前保護を登録: uid=${uid}, name="${expectedName}"`
        );
    }
    
    installBranchNameEditInterceptor();
    window.STJCellMenu = {
        show: showMenuAt,
        hide: hideMenu,
        getTargetCell: () => currentTargetCell,
        setPendingNewEntryName,
        clearPendingNewEntryName,
        applyNameAndKeyToNewEntry,
    };
})();
