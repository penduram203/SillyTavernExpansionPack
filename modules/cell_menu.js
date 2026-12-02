// modules/cell_menu.js
(function () {
    if (window.__stjCellMenuInstalled) return;
    window.__stjCellMenuInstalled = true;

    const MENU_ID = 'stj_cell_context_menu';
    const STYLE_ID = 'stj-cell-context-menu-style';
    const CONFIRM_ID = 'stj_cell_delete_confirm_dialog';
    const CENTER_GAP_PX = 100;

    let currentTargetCell = null;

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

        const inlineDeleteBtn = cell.querySelector(
            '.stj-cell-delete, .stj-delete-btn, [data-action="delete"], button[title*="削除"], button[title*="Delete"]'
        );
        if (inlineDeleteBtn) {
            inlineDeleteBtn.click();
            return true;
        }

        const cellKey = cell.dataset?.cellKey || cell.dataset?.keyword || cell.dataset?.entryUid || null;
        if (typeof window.STJDeleteCellDirectly === 'function') {
            window.STJDeleteCellDirectly(cell, cellKey);
            return true;
        }

        const event = new CustomEvent('stj-cell-menu-delete', {
            detail: { cell, cellKey, direct: true },
            cancelable: true,
        });
        const notCanceled = window.dispatchEvent(event);

        if (notCanceled && cell.parentElement) {
            const parentContainer = cell.parentElement;
            cell.remove();
            parentContainer.dispatchEvent(new Event('change', { bubbles: true }));
        }

        return true;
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
                // TODO: 分岐追加処理を後で実装
                window.dispatchEvent(new CustomEvent('stj-cell-menu-branch', {
                    detail: { cell: targetCell },
                }));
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
