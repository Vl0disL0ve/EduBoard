// Управление карточками (Markdown, LaTeX, Highlight.js, Mermaid, Фото) и умными SVG-связями
window.NodesManager = {
    nodesLayer: null,
    connectionsGroup: null,
    arrowDefs: null,
    pendingLinkFromId: null,
    cardColors: ['#ffffff', '#fef9c3', '#dbeafe', '#dcfce7', '#fce7f3'],

    init() {
        this.nodesLayer = document.getElementById('nodes-layer');
        this.connectionsGroup = document.getElementById('connections-group');
        this.arrowDefs = document.getElementById('arrow-defs');
        window.mermaid?.initialize({ startOnLoad: false, theme: 'default' });
        this.bindGlobalPasteAndDrop();
        this.renderAll();
    },

    syncCamera() {
        if (!this.nodesLayer) return;
        const { x, y, zoom } = BoardState.camera;
        this.nodesLayer.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
        this.renderConnections();
    },

    updateCardPositions() {
        BoardState.cards.forEach(c => {
            const el = this.nodesLayer.querySelector(`[data-id="${c.id}"]`);
            if (el) { el.style.left = `${c.x}px`; el.style.top = `${c.y}px`; }
        });
        this.renderConnections();
    },

    // Обработка вставки скриншотов через Ctrl+V и перетаскивания файлов на рабочую область
    bindGlobalPasteAndDrop() {
        window.addEventListener('paste', e => {
            if (!BoardState.canDraw || ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
            for (const it of (e.clipboardData?.items || [])) {
                if (it.type.startsWith('image/')) { this.addImageCard(it.getAsFile()); break; }
            }
        });

        const ws = document.getElementById('workspace');
        ws.addEventListener('dragover', e => e.preventDefault());
        ws.addEventListener('drop', e => {
            e.preventDefault();
            if (!BoardState.canDraw) return;
            const f = e.dataTransfer?.files?.[0];
            if (!f) return;
            if (f.type.startsWith('image/')) this.addImageCard(f, e.clientX, e.clientY);
            else if (f.name.endsWith('.json') || f.name.endsWith('.eduboard')) {
                window.dispatchEvent(new CustomEvent('eduboard:import-file', { detail: f }));
            }
        });
    },

    createCard(wx, wy, type = 'markdown') {
        if (!BoardState.canDraw) return;
        const isUml = type === 'uml';
        BoardState.cards.push({
            id: `node_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            type,
            title: isUml ? 'Диаграмма Mermaid' : 'Заметка / Код',
            x: Math.round(wx), y: Math.round(wy), width: 320, bg: '#ffffff',
            content: isUml
                ? 'classDiagram\n    class Board {\n        +render()\n    }\n    Board --> Card : содержит'
                : '### Заголовок\nФормула: $E = mc^2$\n```python\ndef solve(x):\n    return x ** 2\n```'
        });
        BoardState.save(true);
        this.renderAll();
        document.querySelector('[data-tool="select"]')?.click();
    },

    // Сжатие изображения в JPEG Base64 и создание самостоятельной карточки-фото
    addImageCard(file, cx = window.innerWidth / 2, cy = window.innerHeight / 2) {
        if (!BoardState.canDraw || !file?.type.startsWith('image/')) return;
        const r = new FileReader();
        r.onload = ev => {
            const img = new Image();
            img.onload = () => {
                const max = 950;
                let { width: w, height: h } = img;
                if (w > max || h > max) {
                    const k = Math.min(max / w, max / h);
                    w = Math.round(w * k); h = Math.round(h * k);
                }
                const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
                c.getContext('2d').drawImage(img, 0, 0, w, h);

                const wp = window.boardInstance.screenToWorld(cx, cy);
                const dw = Math.min(w, 380), dh = Math.round(h * (dw / w));
                BoardState.cards.push({
                    id: `img_${Date.now()}`, type: 'image', title: file.name || 'Изображение',
                    x: Math.round(wp.x - dw / 2), y: Math.round(wp.y - dh / 2),
                    width: dw, height: dh, bg: '#ffffff', content: c.toDataURL('image/jpeg', 0.85)
                });
                BoardState.save(true);
                this.renderAll();
            };
            img.src = ev.target.result;
        };
        r.readAsDataURL(file);
    },

    // Конвейер рендера: защита LaTeX -> Markdown -> KaTeX -> Highlight.js -> Mermaid
    async renderCardContent(body, card) {
        if (card.type === 'image') {
            body.className = 'card-body image-body';
            body.innerHTML = `<img src="${card.content}" alt="${card.title}">`;
            return;
        }
        body.className = 'card-body';

        if (card.type === 'uml') {
            const box = Object.assign(document.createElement('div'), { className: 'mermaid-container' });
            body.innerHTML = '';
            body.appendChild(box);
            if (window.mermaid) {
                try {
                    const { svg } = await mermaid.render(`mmd_${card.id}_${Date.now()}`, card.content);
                    box.innerHTML = svg;
                } catch (e) {
                    box.innerHTML = `<pre style="color:#dc2626">Ошибка синтаксиса Mermaid:\n${e.message}</pre>`;
                }
            }
            return;
        }

        // Изолируем блоки LaTeX перед парсингом Markdown, чтобы символы _ и * не ломали формулы
        const math = [];
        const safe = card.content.replace(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g, m => `@@MATH_${math.push(m) - 1}@@`);
        let html = window.marked ? marked.parse(safe) : safe.replace(/\n/g, '<br>');
        body.innerHTML = html.replace(/@@MATH_(\d+)@@/g, (_, i) => math[+i]);

        window.renderMathInElement?.(body, {
            delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }],
            throwOnError: false
        });

        // Оборачиваем блоки кода в плашку с названием языка программирования
        body.querySelectorAll('pre code').forEach(codeEl => {
            window.hljs?.highlightElement(codeEl);
            const pre = codeEl.parentElement;
            if (pre.parentElement.classList.contains('code-wrapper')) return;
            const lang = ([...codeEl.classList].find(c => c.startsWith('language-')) || '').replace('language-', '') || 'code';
            const wrap = Object.assign(document.createElement('div'), { className: 'code-wrapper' });
            wrap.appendChild(Object.assign(document.createElement('div'), { className: 'code-lang-header', textContent: lang }));
            pre.replaceWith(wrap);
            wrap.appendChild(pre);
        });
    },

    renderAll() {
        this.nodesLayer.innerHTML = '';

        BoardState.cards.forEach(card => {
            const el = Object.assign(document.createElement('div'), {
                className: `board-card ${card.type === 'uml' ? 'uml-card' : ''} ${BoardState.selectedCardIds.has(card.id) ? 'selected' : ''} ${this.pendingLinkFromId === card.id ? 'link-selected' : ''}`
            });
            el.dataset.id = card.id;
            Object.assign(el.style, { left: `${card.x}px`, top: `${card.y}px`, width: `${card.width || 320}px`, backgroundColor: card.bg || '#ffffff' });
            if (card.height) el.style.height = `${card.height}px`;

            const header = Object.assign(document.createElement('div'), { className: 'card-header' });
            header.innerHTML = `
                <span class="card-title" title="Двойной клик — переименовать">${card.title || 'Блок'}</span>
                <div class="card-actions">
                    <button class="btn-card-rename" title="Переименовать">🏷️</button>
                    ${card.type !== 'image' ? '<button class="btn-card-color" title="Цвет фона">🎨</button><button class="btn-card-edit" title="Редактировать">✏️</button>' : ''}
                    <button class="btn-card-del" title="Удалить">✕</button>
                </div>`;

            const body = document.createElement('div');
            this.renderCardContent(body, card);
            el.append(header, body);
            this.nodesLayer.appendChild(el);

            // Перетаскивание карточки за шапку (только при наличии прав редактирования)
            let drag = null;
            header.addEventListener('pointerdown', e => {
                if (!BoardState.canDraw || e.target.closest('button')) return;
                e.stopPropagation();
                if (BoardState.tool === 'select' && !BoardState.selectedCardIds.has(card.id)) {
                    if (!e.shiftKey) BoardState.clearSelection();
                    BoardState.selectedCardIds.add(card.id);
                    window.boardInstance?.render();
                    this.nodesLayer.querySelectorAll('.board-card').forEach(n => n.classList.toggle('selected', BoardState.selectedCardIds.has(n.dataset.id)));
                }
                drag = { sx: e.clientX, sy: e.clientY, ox: card.x, oy: card.y };
            });

            window.addEventListener('pointermove', e => {
                if (!drag) return;
                card.x = Math.round(drag.ox + (e.clientX - drag.sx) / BoardState.camera.zoom);
                card.y = Math.round(drag.oy + (e.clientY - drag.sy) / BoardState.camera.zoom);
                el.style.left = `${card.x}px`; el.style.top = `${card.y}px`;
                this.renderConnections();
            });

            window.addEventListener('pointerup', () => {
                if (drag) { drag = null; card.width = el.offsetWidth; card.height = el.offsetHeight; BoardState.save(true); }
            });

            // Сохранение размеров после ресайза пользователем за правый нижний угол
            el.addEventListener('pointerup', () => {
                if (BoardState.canDraw && (el.offsetWidth !== card.width || el.offsetHeight !== card.height)) {
                    card.width = el.offsetWidth; card.height = el.offsetHeight;
                    BoardState.save(true); this.renderConnections();
                }
            });

            const rename = e => {
                e.stopPropagation();
                if (!BoardState.canDraw) return;
                const t = prompt('Новое название блока:', card.title || '');
                if (t !== null && t.trim()) { card.title = t.trim(); BoardState.save(true); this.renderAll(); }
            };
            header.querySelector('.btn-card-rename').addEventListener('click', rename);
            header.querySelector('.card-title').addEventListener('dblclick', rename);

            // Открытие текстового редактора с поддержкой клавиши Tab (4 пробела)
            const openEditor = e => {
                e?.stopPropagation();
                if (!BoardState.canDraw || card.type === 'image' || el.querySelector('.card-editor')) return;
                const ta = Object.assign(document.createElement('textarea'), { className: 'card-editor', value: card.content });
                body.innerHTML = '';
                body.appendChild(ta);
                ta.focus();

                ta.addEventListener('keydown', ev => {
                    if (ev.key === 'Tab') {
                        ev.preventDefault();
                        const s = ta.selectionStart, end = ta.selectionEnd;
                        if (ev.shiftKey) {
                            const lineStart = ta.value.lastIndexOf('\n', s - 1) + 1;
                            const removed = ta.value.slice(lineStart, lineStart + 4).match(/^ {1,4}/)?.[0].length || 0;
                            if (removed) {
                                ta.value = ta.value.slice(0, lineStart) + ta.value.slice(lineStart + removed);
                                ta.selectionStart = Math.max(lineStart, s - removed);
                                ta.selectionEnd = Math.max(lineStart, end - removed);
                            }
                        } else {
                            ta.value = `${ta.value.slice(0, s)}    ${ta.value.slice(end)}`;
                            ta.selectionStart = ta.selectionEnd = s + 4;
                        }
                    } else if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') ta.blur();
                });

                ta.addEventListener('blur', () => {
                    card.content = ta.value;
                    BoardState.save(true);
                    this.renderCardContent(body, card);
                    this.renderConnections();
                });
            };

            header.querySelector('.btn-card-edit')?.addEventListener('click', openEditor);
            body.addEventListener('dblclick', openEditor);

            header.querySelector('.btn-card-color')?.addEventListener('click', e => {
                e.stopPropagation();
                if (!BoardState.canDraw) return;
                card.bg = this.cardColors[(this.cardColors.indexOf(card.bg || '#ffffff') + 1) % this.cardColors.length];
                el.style.backgroundColor = card.bg;
                BoardState.save(true);
            });

            header.querySelector('.btn-card-del').addEventListener('click', e => {
                e.stopPropagation();
                if (!BoardState.canDraw) return;
                BoardState.cards = BoardState.cards.filter(c => c.id !== card.id);
                BoardState.connections = BoardState.connections.filter(cn => cn.fromId !== card.id && cn.toId !== card.id);
                BoardState.save(true);
                this.renderAll();
            });

            // Выбор карточки в режиме выделения или создание связи между блоками
            el.addEventListener('click', e => {
                if (e.target.closest('button') || el.querySelector('.card-editor')) return;
                e.stopPropagation();

                if (BoardState.tool === 'select') {
                    if (!e.shiftKey) BoardState.clearSelection();
                    BoardState.selectedCardIds.add(card.id);
                    window.boardInstance?.render();
                    this.renderAll();
                } else if (BoardState.tool === 'link' && BoardState.canDraw) {
                    if (!this.pendingLinkFromId) { this.pendingLinkFromId = card.id; this.renderAll(); }
                    else if (this.pendingLinkFromId !== card.id) {
                        BoardState.connections.push({
                            id: `conn_${Date.now()}`, fromId: this.pendingLinkFromId, toId: card.id,
                            label: '', color: '#475569', dashed: false, arrowType: 'end'
                        });
                        this.pendingLinkFromId = null;
                        BoardState.save(true);
                        this.renderAll();
                    }
                }
            });
        });

        this.syncCamera();
    },

    createFreeConnection(wx, wy) {
        if (!BoardState.canDraw) return;
        const id = `conn_${Date.now()}`;
        BoardState.connections.push({
            id, fromPt: { x: Math.round(wx), y: Math.round(wy) }, toPt: { x: Math.round(wx + 150), y: Math.round(wy) },
            label: '', color: '#475569', dashed: false, arrowType: 'end'
        });
        BoardState.selectedConnectionId = id;
        BoardState.save(true);
        this.renderConnections();
        window.updateLinkSettingsUI?.();
    },

    getCardRect(id) {
        const c = BoardState.cards.find(x => x.id === id);
        if (!c) return null;
        const dom = this.nodesLayer.querySelector(`[data-id="${id}"]`);
        return { x: c.x, y: c.y, w: dom?.offsetWidth || c.width || 300, h: dom?.offsetHeight || c.height || 140 };
    },

    // Расчёт точки пересечения луча с границей прямоугольника карточки (со смещением для параллельных связей)
    getRectBoundary(rect, target, offset = 0) {
        const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
        const dx = target.x - cx, dy = target.y - cy;
        if (dx === 0 && dy === 0) return { x: cx, y: cy };
        const scale = 1 / Math.max(Math.abs(dx) / (rect.w / 2), Math.abs(dy) / (rect.h / 2));
        const len = Math.hypot(dx, dy) || 1;
        return { x: cx + dx * scale + (-dy / len) * offset, y: cy + dy * scale + (dx / len) * offset };
    },

    // Сглаженный маршрут связи с автоматическим обходом промежуточных карточек
    buildSmoothRoute(p1, p2, ignoreIds, laneOffset) {
        const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
        const dx = p2.x - p1.x, dy = p2.y - p1.y, len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len;
        let ctrl = { x: mx + nx * laneOffset * 1.4, y: my + ny * laneOffset * 1.4 };

        for (const c of BoardState.cards) {
            if (ignoreIds.includes(c.id)) continue;
            const r = this.getCardRect(c.id);
            if (!r) continue;
            const pad = 28, hit = [0.25, 0.5, 0.75].some(t => {
                const bx = (1 - t) * (1 - t) * p1.x + 2 * (1 - t) * t * ctrl.x + t * t * p2.x;
                const by = (1 - t) * (1 - t) * p1.y + 2 * (1 - t) * t * ctrl.y + t * t * p2.y;
                return bx >= r.x - pad && bx <= r.x + r.w + pad && by >= r.y - pad && by <= r.y + r.h + pad;
            });
            if (hit) {
                const detours = [
                    { x: r.x - 45, y: r.y - 45 }, { x: r.x + r.w + 45, y: r.y - 45 },
                    { x: r.x - 45, y: r.y + r.h + 45 }, { x: r.x + r.w + 45, y: r.y + r.h + 45 }
                ];
                ctrl = detours.reduce((best, d) => Math.hypot(d.x - mx, d.y - my) < Math.hypot(best.x - mx, best.y - my) ? d : best);
                break;
            }
        }
        return { d: `M ${p1.x} ${p1.y} Q ${ctrl.x} ${ctrl.y} ${p2.x} ${p2.y}`, labelPt: { x: 0.25 * p1.x + 0.5 * ctrl.x + 0.25 * p2.x, y: 0.25 * p1.y + 0.5 * ctrl.y + 0.25 * p2.y } };
    },

    renderConnections() {
        if (!this.connectionsGroup) return;
        this.connectionsGroup.innerHTML = '';
        this.arrowDefs.innerHTML = '';

        const { x: camX, y: camY, zoom } = BoardState.camera;
        const pairCounts = new Map();

        BoardState.connections.forEach(conn => {
            let p1, p2, ignore = [];
            if (conn.fromId && conn.toId) {
                const r1 = this.getCardRect(conn.fromId), r2 = this.getCardRect(conn.toId);
                if (!r1 || !r2) return;
                const pairKey = [conn.fromId, conn.toId].sort().join('::');
                const idx = pairCounts.get(pairKey) || 0;
                pairCounts.set(pairKey, idx + 1);
                const dir = conn.fromId < conn.toId ? 1 : -1;
                const lane = idx === 0 ? 0 : (idx % 2 === 1 ? Math.ceil(idx / 2) : -idx / 2) * 34 * dir;

                p1 = this.getRectBoundary(r1, { x: r2.x + r2.w / 2, y: r2.y + r2.h / 2 }, lane);
                p2 = this.getRectBoundary(r2, { x: r1.x + r1.w / 2, y: r1.y + r1.h / 2 }, lane);
                ignore = [conn.fromId, conn.toId];
                var route = this.buildSmoothRoute(p1, p2, ignore, lane);
            } else if (conn.fromPt && conn.toPt) {
                p1 = conn.fromPt; p2 = conn.toPt;
                var route = this.buildSmoothRoute(p1, p2, [], 0);
            } else return;

            const toScreen = pt => ({ x: pt.x * zoom + camX, y: pt.y * zoom + camY });
            const sp1 = toScreen(p1), sp2 = toScreen(p2);
            const pathD = route.d.replace(/(-?\d+\.?\d*)\s+(-?\d+\.?\d*)/g, (_, x, y) => `${+x * zoom + camX} ${+y * zoom + camY}`);

            const color = conn.color || '#475569';
            const markerId = `arr_${conn.id}`;
            this.arrowDefs.insertAdjacentHTML('beforeend', `<marker id="${markerId}" markerWidth="10" markerHeight="7" refX="8" refY="3.5" orient="auto-start-reverse"><polygon points="0 0, 10 3.5, 0 7" fill="${color}"/></marker>`);

            const makeSvg = (tag, attrs) => {
                const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
                Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
                return el;
            };

            const isSel = BoardState.selectedConnectionId === conn.id;
            const vis = makeSvg('path', {
                d: pathD, class: 'connection-line', stroke: isSel ? '#2563eb' : color,
                'stroke-width': isSel ? 3.5 : 2.2,
                ...(conn.dashed ? { 'stroke-dasharray': '6,5' } : {}),
                ...(conn.arrowType !== 'none' ? { 'marker-end': `url(#${markerId})` } : {}),
                ...(conn.arrowType === 'both' ? { 'marker-start': `url(#${markerId})` } : {})
            });

            const hit = makeSvg('path', { d: pathD, class: 'connection-hit' });
            hit.addEventListener('click', e => {
                e.stopPropagation();
                BoardState.clearSelection();
                BoardState.selectedConnectionId = conn.id;
                window.boardInstance?.render();
                this.renderAll();
                window.updateLinkSettingsUI?.();
            });

            this.connectionsGroup.append(vis, hit);

            if (conn.label) {
                const lp = toScreen(route.labelPt);
                const txt = makeSvg('text', { x: lp.x, y: lp.y - 6, 'text-anchor': 'middle', class: 'connection-label' });
                txt.textContent = conn.label;
                this.connectionsGroup.appendChild(txt);
            }

            // Перетаскиваемые маркеры концов для свободных стрелок (при наличии прав редактирования)
            if (isSel && conn.fromPt && conn.toPt && BoardState.canDraw) {
                [{ pt: conn.fromPt, s: sp1 }, { pt: conn.toPt, s: sp2 }].forEach(end => {
                    const h = makeSvg('circle', { cx: end.s.x, cy: end.s.y, r: 6, fill: '#fff', stroke: '#2563eb', 'stroke-width': 2, style: 'pointer-events:auto;cursor:move' });
                    h.addEventListener('pointerdown', e => {
                        e.stopPropagation();
                        const move = mv => {
                            const wp = window.boardInstance.screenToWorld(mv.clientX, mv.clientY);
                            end.pt.x = Math.round(wp.x); end.pt.y = Math.round(wp.y);
                            this.renderConnections();
                        };
                        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); BoardState.save(true); };
                        window.addEventListener('pointermove', move);
                        window.addEventListener('pointerup', up);
                    });
                    this.connectionsGroup.appendChild(h);
                });
            }
        });
    }
};
