// modules/cell_menu.js
(function () {
    if (window.__stjCellMenuInstalled) return;
    window.__stjCellMenuInstalled = true;

    const MENU_ID = 'stj_cell_context_menu';
    const STYLE_ID = 'stj-cell-context-menu-style';
    const CONFIRM_ID = 'stj_cell_delete_confirm_dialog';
    const BRANCH_DIALOG_ID = 'stj_branch_input_dialog';
    const CENTER_GAP_PX = 100;

    let currentTargetCell = null;
    let pendingBranchDraft = null;

    function isAnyCellModalOpen() {
        const cellModal = document.getElementById('stj_cell_modal');
        if (cellModal && cellModal.style.display && cellModal.style.display !== 'none') {
            return true;
        }
        return false;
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

    async function deleteCellDirectly(cell) {
        if (!cell) return false;
        if (isAnyCellModalOpen()) return false;

        const label = getCellLabelForConfirm(cell);
        const confirmed = await showDeleteConfirmDialog(label);
        if (!confirmed) return false;

        const identifiers = extractCellIdentifiers(cell);

        if (typeof window.STJDeleteCellDirectly === 'function') {
            await window.STJDeleteCellDirectly(cell, identifiers);
        }

        if (cell.parentElement) {
            const parentContainer = cell.parentElement;
            cell.remove();
            parentContainer.dispatchEvent(new Event('change', { bubbles: true }));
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

        // 1. 現在の DOM 上にある対象セル（最新参照）から直接探す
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

        // 2. 対応する .world_entry から .lbe-choice-add を探す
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

        // 3. 画面上に存在する .lbe-choice-add を返す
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

    async function createEmptyLorebookEntry(sourceInfo) {
        // 1. ロアブック編集画面の #world_popup_new ボタンがあればクリック
        const popupNewBtn = document.getElementById('world_popup_new');
        if (popupNewBtn && typeof popupNewBtn.click === 'function') {
            try {
                popupNewBtn.focus({ preventScroll: true });
            } catch (_) { /* ignore */ }
            popupNewBtn.click();
            if (window.$) {
                try {
                    window.$(popupNewBtn).trigger('click');
                } catch (_) { /* ignore */ }
            }
            return true;
        }

        // 2. stj_editor.js 側で公開されている新規エントリ作成関数があれば利用
        if (typeof window.STJCreateEmptyWorldEntry === 'function') {
            return await window.STJCreateEmptyWorldEntry(sourceInfo);
        }

        // 3. SillyTavern の world-info.js モジュール経由で新規エントリを追加・保存
        const lbeApi = window.LorebookExpansion || null;
        const worldName =
            sourceInfo?.worldName ||
            (typeof lbeApi?.getChoicesWorldName === 'function' ? lbeApi.getChoicesWorldName() : null) ||
            (typeof lbeApi?.getCurrentWorldName === 'function' ? lbeApi.getCurrentWorldName() : null) ||
            null;

        if (!worldName) {
            console.warn('[STJ Branch] 対象ワールド名が特定できないため新規エントリ作成をスキップしました');
            return false;
        }

        try {
            const wiMod = typeof lbeApi?.getWorldInfoModule === 'function'
                ? await lbeApi.getWorldInfoModule()
                : await import('../../../../world-info.js');

            if (!wiMod) {
                console.warn('[STJ Branch] world-info.js モジュールを取得できません');
                return false;
            }

            if (typeof wiMod.createNewWorldInfoEntry === 'function') {
                await wiMod.createNewWorldInfoEntry(worldName);
                return true;
            }

            const book = wiMod.world_info?.[worldName] || window.world_info?.[worldName];
            if (!book) {
                console.warn(`[STJ Branch] world_info["${worldName}"] が見つかりません`);
                return false;
            }

            if (!book.entries || typeof book.entries !== 'object') {
                book.entries = {};
            }

            const existingUids = Object.keys(book.entries)
                .map((k) => Number(k))
                .filter((n) => Number.isFinite(n));
            const nextUid = existingUids.length > 0 ? Math.max(...existingUids) + 1 : 0;

            book.entries[String(nextUid)] = {
                uid: nextUid,
                key: [],
                keysecondary: [],
                comment: '',
                content: '',
                constant: false,
                vectorized: false,
                selective: true,
                selectiveLogic: 0,
                addMemo: true,
                order: 100,
                position: 0,
                disable: false,
                excludeRecursion: false,
                preventRecursion: false,
                delayUntilRecursion: false,
                probability: 100,
                useProbability: true,
                depth: 4,
                group: '',
                groupOverride: false,
                groupWeight: 100,
                scanDepth: null,
                caseSensitive: null,
                matchWholeWords: null,
                useGroupScoring: null,
                automationId: '',
                role: null,
                sticky: 0,
                cooldown: 0,
                delay: 0,
                displayIndex: nextUid,
            };

            if (typeof wiMod.saveWorldInfo === 'function') {
                await wiMod.saveWorldInfo(worldName, book, true);
            } else if (typeof window.saveWorldInfo === 'function') {
                await window.saveWorldInfo(worldName, book, true);
            }

            if (typeof lbeApi?.clearWorldInfoEntriesCache === 'function') {
                lbeApi.clearWorldInfoEntriesCache(worldName);
            }

            return true;
        } catch (err) {
            console.error('[STJ Branch] world-info.js 経由の新規エントリ作成エラー:', err);
            return false;
        }
    }

    let isApplyingBranchDraft = false;

    async function appendChoiceToLorebookData(text, sourceInfo) {
        const lbe = window.LorebookExpansion;
        if (!lbe || typeof lbe.getDataFor !== 'function' || typeof lbe.setDataFor !== 'function') {
            console.warn('[STJ Branch] window.LorebookExpansion が利用できません');
            return false;
        }

        const worldName =
            sourceInfo?.worldName ||
            (typeof lbe.getChoicesWorldName === 'function' ? lbe.getChoicesWorldName() : null) ||
            (typeof lbe.getCurrentWorldName === 'function' ? lbe.getCurrentWorldName() : null);

        const uid = sourceInfo?.uid ?? sourceInfo?.sourceCell?.dataset?.uid ?? null;
        if (!worldName || uid === null || uid === undefined || uid === '') {
            console.warn('[STJ Branch] worldName または uid が特定できません:', { worldName, uid });
            return false;
        }

        const entryObj = sourceInfo?.entry || {
            uid: /^\d+$/.test(String(uid)) ? Number(uid) : uid,
            comment: sourceInfo?.comment || '',
            key: sourceInfo?.keyword ? [sourceInfo.keyword] : [],
            keys: sourceInfo?.keyword ? [sourceInfo.keyword] : [],
        };

        const currentData = lbe.getDataFor(worldName, uid, entryObj);
        const nextChoices = Array.isArray(currentData.choices) ? [...currentData.choices] : [];
        nextChoices.push(String(text ?? '').trim());

        lbe.setDataFor(worldName, uid, entryObj, {
            ...currentData,
            choices: nextChoices,
        });

        if (typeof lbe.clearWorldInfoEntriesCache === 'function') {
            lbe.clearWorldInfoEntriesCache(worldName);
        }

        return true;
    }

    async function storePendingBranchDraft(text, sourceInfo) {
        if (isApplyingBranchDraft) {
            console.warn('[STJ Branch] 二重実行を防止しました');
            return;
        }
        isApplyingBranchDraft = true;

        try {
            const draft = {
                text,
                createdAt: Date.now(),
                source: sourceInfo,
            };
            pendingBranchDraft = draft;
            window.STJPendingBranchDraft = draft;

            // 1. 対象セルのエントリへ選択肢を追加（DOMボタンがある場合はそちらも同期）
            await appendChoiceToLorebookData(text, sourceInfo);
            triggerChoiceAddForCell(sourceInfo?.sourceCell, text, sourceInfo);

            // 2. 新規エントリ作成（1回のみ）
            await createEmptyLorebookEntry(sourceInfo);

            window.dispatchEvent(new CustomEvent('stj-cell-menu-branch-confirmed', {
                detail: draft,
            }));
        } finally {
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

    window.STJCellMenu = {
        show: showMenuAt,
        hide: hideMenu,
        getTargetCell: () => currentTargetCell,
    };
})();
