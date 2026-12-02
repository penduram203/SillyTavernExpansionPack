// modules/cell_menu.js
(function () {
    if (window.__stjCellMenuInstalled) return;
    window.__stjCellMenuInstalled = true;

    const MENU_ID = 'stj_cell_context_menu';
    const STYLE_ID = 'stj-cell-context-menu-style';
    const CENTER_GAP_PX = 100;

    let currentTargetCell = null;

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
            e.stopPropagation();
            const btn = e.target.closest('.stj-cell-ctx-btn');
            if (!btn) return;

            const action = btn.dataset.action;
            const targetCell = currentTargetCell;

            if (action === 'delete') {
                // TODO: セル削除処理を後で実装
                window.dispatchEvent(new CustomEvent('stj-cell-menu-delete', {
                    detail: { cell: targetCell },
                }));
                hideMenu();
                return;
            }

            if (action === 'branch') {
                // TODO: 分岐追加処理を後で実装
                window.dispatchEvent(new CustomEvent('stj-cell-menu-branch', {
                    detail: { cell: targetCell },
                }));
                hideMenu();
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
        const menu = ensureMenuElement();
        currentTargetCell = cell;

        menu.style.left = '0px';
        menu.style.top = '0px';
        menu.classList.add('visible');

        const rect = menu.getBoundingClientRect();
        const spacer = menu.querySelector('.stj-cell-ctx-spacer');
        const spacerRect = spacer ? spacer.getBoundingClientRect() : null;

        // スペーサーの中心X座標を右クリック座標 clientX に一致させ、垂直中心を clientY に合わせる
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
        const exportModal = document.getElementById('stj_export_modal');
        if (!exportModal || exportModal.style.display === 'none') return null;
        if (!exportModal.contains(target)) return null;

        // ツリー上のセル・独立セルパネル上のセル・特殊セル（デフォルト／サムネ）を対象とする
        return target.closest('.stj-keyword-item, .stj-standalone-cell-item, .stj-special-item');
    }

    document.addEventListener('contextmenu', (e) => {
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
