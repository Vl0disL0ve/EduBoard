// Инициализация модулей, привязка элементов интерфейса, палитры, справки и экспорта
document.addEventListener('DOMContentLoaded', () => {
    let board;
    try {
        BoardState.init();
        board = new InfiniteCanvas('board-canvas');
        window.boardInstance = board;
        window.NodesManager.init();
        window.BoardSync.init(board);
    } catch (err) {
        console.error('Ошибка инициализации модуля:', err);
    }

    const workspace = document.getElementById('workspace');
    const shapeSettings = document.getElementById('shape-settings');
    const linkSettings = document.getElementById('link-settings');
    const helpModal = document.getElementById('help-modal');

    const hints = {
        select: 'Выделите объекты рамкой или <b>Shift+клик</b>. Группу можно тащить за любое место внутри рамки.',
        pan: 'Тяните экран или зажмите <b>ПКМ / Пробел</b> для перемещения холста.',
        pen: 'Рисует поверх карточек и фото. <b>Ctrl+Z</b> отменяет последний штрих.',
        eraser: 'Мягкий ластик: стирает участки линий и удаляет фигуры.',
        shape: 'Выберите фигуру и заливку выше, затем тяните по холсту.',
        card: 'Кликните по холсту для создания блока <b>Markdown + LaTeX + Код</b>.',
        uml: 'Кликните по холсту для создания диаграммы <b>Mermaid / UML</b>.',
        link: 'Кликните по двум карточкам для связи или по пустому месту для свободной стрелки.'
    };

    // Мобильное меню настроек и окно справочника
    document.getElementById('btn-toggle-props').onclick = () => document.getElementById('properties-panel').classList.toggle('mobile-open');
    document.getElementById('btn-help').onclick = () => helpModal.style.display = 'flex';
    document.getElementById('btn-close-help').onclick = () => helpModal.style.display = 'none';
    helpModal.onclick = e => { if (e.target === helpModal) helpModal.style.display = 'none'; };

    // Переключение активного инструмента на левом тулбаре
    document.querySelectorAll('.tool-btn[data-tool]').forEach(btn => {
        btn.onclick = () => {
            if (btn.classList.contains('edit-tool') && !BoardState.canDraw) return;
            document.querySelectorAll('.tool-btn[data-tool]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            BoardState.tool = btn.dataset.tool;
            window.NodesManager?.renderAll();
            if (window.NodesManager) window.NodesManager.pendingLinkFromId = null;

            shapeSettings.style.display = BoardState.tool === 'shape' ? 'flex' : 'none';
            workspace.className = BoardState.tool === 'pan' ? 'panning' : BoardState.tool === 'select' ? '' : 'drawing';
            if (board) {
                board.canvas.style.pointerEvents = ['pen', 'eraser', 'shape', 'pan'].includes(BoardState.tool) ? 'auto' : 'none';
                board.render();
            }
            document.getElementById('tool-hint').innerHTML = hints[BoardState.tool] || '';
        };
    });

    // Настройки геометрических фигур
    document.getElementById('shape-type-select').onchange = e => BoardState.shapeType = e.target.value;
    document.getElementById('shape-fill-picker').oninput = e => {
        BoardState.shapeFillColor = e.target.value;
        document.getElementById('shape-fill-transparent').checked = BoardState.shapeFillTransparent = false;
    };
    document.getElementById('shape-fill-transparent').onchange = e => BoardState.shapeFillTransparent = e.target.checked;

    // Контекстная панель настройки выделенной стрелки связи
    const getSelConn = () => BoardState.connections.find(c => c.id === BoardState.selectedConnectionId);
    window.updateLinkSettingsUI = () => {
        const c = getSelConn();
        linkSettings.style.display = (c && BoardState.canDraw) ? 'flex' : 'none';
        if (!c) return;
        document.getElementById('link-color-picker').value = c.color || '#475569';
        document.getElementById('link-style-select').value = c.dashed ? 'dashed' : 'solid';
        document.getElementById('link-arrow-select').value = c.arrowType || 'end';
    };

    const editConn = fn => { const c = getSelConn(); if (c && BoardState.canDraw) { fn(c); BoardState.save(true); window.NodesManager?.renderConnections(); } };
    document.getElementById('link-color-picker').oninput = e => editConn(c => c.color = e.target.value);
    document.getElementById('link-style-select').onchange = e => editConn(c => c.dashed = e.target.value === 'dashed');
    document.getElementById('link-arrow-select').onchange = e => editConn(c => c.arrowType = e.target.value);
    document.getElementById('btn-link-label').onclick = () => editConn(c => { const t = prompt('Подпись:', c.label || ''); if (t !== null) c.label = t; });
    document.getElementById('btn-link-delete').onclick = () => {
        if (!BoardState.canDraw) return;
        BoardState.connections = BoardState.connections.filter(c => c.id !== BoardState.selectedConnectionId);
        BoardState.selectedConnectionId = null;
        BoardState.save(true); window.NodesManager?.renderConnections(); window.updateLinkSettingsUI();
    };

    // Палитра, закладки цветов и толщина кисти
    const swatchesBox = document.getElementById('color-swatches');
    const colorPicker = document.getElementById('color-picker');
    const renderSwatches = () => {
        swatchesBox.innerHTML = '';
        BoardState.savedColors.forEach(hex => {
            const el = Object.assign(document.createElement('div'), { className: `swatch ${hex === BoardState.color ? 'active' : ''}`, title: hex });
            el.style.backgroundColor = hex;
            el.onclick = () => { BoardState.color = colorPicker.value = hex; renderSwatches(); };

            const del = Object.assign(document.createElement('button'), { className: 'swatch-del', textContent: '✕' });
            del.onclick = e => { e.stopPropagation(); BoardState.savedColors = BoardState.savedColors.filter(c => c !== hex); BoardState.save(false); renderSwatches(); };
            el.appendChild(del);
            swatchesBox.appendChild(el);
        });
    };
    renderSwatches();

    colorPicker.oninput = e => { BoardState.color = e.target.value; renderSwatches(); };
    document.getElementById('btn-save-color').onclick = () => {
        if (!BoardState.savedColors.includes(BoardState.color)) { BoardState.savedColors.push(BoardState.color); BoardState.save(false); renderSwatches(); }
    };
    document.getElementById('brush-size').oninput = e => {
        BoardState.size = +e.target.value;
        document.getElementById('size-value').textContent = BoardState.size;
    };

    // Кнопки верхней панели: отмена, очистка, экспорт/импорт .eduboard и скриншот PNG
    document.getElementById('btn-undo').onclick = () => { if (BoardState.undo()) board?.render(); };
    document.getElementById('btn-clear').onclick = () => { if (BoardState.canDraw && confirm('Очистить доску?')) { BoardState.clear(); board?.render(); window.NodesManager?.renderAll(); } };

    document.getElementById('btn-export').onclick = () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(BoardState.exportData(), null, 2)], { type: 'application/json' }));
        Object.assign(document.createElement('a'), { href: url, download: `board-${new Date().toISOString().slice(0, 10)}.eduboard` }).click();
        URL.revokeObjectURL(url);
    };

    const importInput = document.getElementById('import-file-input');
    const loadFile = file => {
        if (!file || !BoardState.canDraw) return;
        const r = new FileReader();
        r.onload = e => {
            try {
                BoardState.importData(JSON.parse(e.target.result), true);
                document.getElementById('zoom-level').textContent = `${Math.round(BoardState.camera.zoom * 100)}%`;
                board?.render(); window.NodesManager?.renderAll();
            } catch (err) { alert('Ошибка: ' + err.message); }
        };
        r.readAsText(file);
    };
    document.getElementById('btn-import').onclick = () => { if (BoardState.canDraw) importInput.click(); };
    importInput.onchange = e => { loadFile(e.target.files[0]); importInput.value = ''; };
    window.addEventListener('eduboard:import-file', e => loadFile(e.detail));

    document.getElementById('btn-export-png').onclick = async () => {
        const snap = [new Set(BoardState.selectedElementIndices), new Set(BoardState.selectedCardIds), BoardState.selectedConnectionId];
        BoardState.clearSelection(); board?.render(); window.NodesManager?.renderAll();
        try {
            const shot = await html2canvas(workspace, { backgroundColor: '#f8fafc', useCORS: true });
            Object.assign(document.createElement('a'), { href: shot.toDataURL('image/png'), download: `eduboard-${new Date().toISOString().slice(0, 10)}.png` }).click();
        } finally {
            [BoardState.selectedElementIndices, BoardState.selectedCardIds, BoardState.selectedConnectionId] = snap;
            board?.render(); window.NodesManager?.renderAll();
        }
    };

    const imgInput = document.getElementById('image-file-input');
    document.getElementById('btn-add-image').onclick = () => { if (BoardState.canDraw) imgInput.click(); };
    imgInput.onchange = e => { window.NodesManager?.addImageCard(e.target.files[0]); imgInput.value = ''; };

    // Управление масштабом камеры
    const setZoom = z => {
        BoardState.camera.zoom = Math.min(Math.max(z, 0.2), 4);
        document.getElementById('zoom-level').textContent = `${Math.round(BoardState.camera.zoom * 100)}%`;
        board?.render();
    };
    document.getElementById('zoom-in').onclick = () => setZoom(BoardState.camera.zoom * 1.2);
    document.getElementById('zoom-out').onclick = () => setZoom(BoardState.camera.zoom * 0.8);
    document.getElementById('zoom-reset').onclick = () => { BoardState.camera = { x: 0, y: 0, zoom: 1 }; setZoom(1); };
});
