// Движок бесконечного холста: сетка, зум, панорамирование, кисть, мягкий ластик, фигуры и групповое выделение
class InfiniteCanvas {
    constructor(canvasId) {
        this.gridCanvas = document.getElementById('grid-canvas');
        this.gridCtx = this.gridCanvas.getContext('2d');
        this.canvas = document.getElementById(canvasId);
        this.ctx = this.canvas.getContext('2d');
        this.workspace = document.getElementById('workspace');

        this.mode = null;
        this.spacePressed = false;
        this.startPan = { x: 0, y: 0 };
        this.selectionBox = null;
        this.lastDragWorld = { x: 0, y: 0 };
        this.lastEraseWorld = null;
        this.resizeMeta = null;
        this.currentElement = null;
        this.pointerScreen = null;
        this.pinch = { dist: 0, zoom: 1, mid: null };

        this.resize();
        this.bindEvents();
        this.render();
    }

    resize() {
        this.gridCanvas.width = this.canvas.width = window.innerWidth;
        this.gridCanvas.height = this.canvas.height = window.innerHeight;
        this.render();
    }

    // Перевод экранных координат события (мышь / стилус / палец) в мировые координаты доски
    screenToWorld(clientX, clientY) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: (clientX - rect.left - BoardState.camera.x) / BoardState.camera.zoom,
            y: (clientY - rect.top - BoardState.camera.y) / BoardState.camera.zoom
        };
    }

    getBounds(el) {
        if (el.type === 'path') {
            const xs = el.points.map(p => p.x), ys = el.points.map(p => p.y);
            const pad = (el.size || 3) / 2 + 4;
            const minX = Math.min(...xs), minY = Math.min(...ys);
            return { x: minX - pad, y: minY - pad, w: Math.max(...xs) - minX + pad * 2, h: Math.max(...ys) - minY + pad * 2 };
        }
        return { x: Math.min(el.x1, el.x2), y: Math.min(el.y1, el.y2), w: Math.abs(el.x2 - el.x1), h: Math.abs(el.y2 - el.y1) };
    }

    // Единый прямоугольник выделения для всех выбранных рисунков, фигур и карточек
    getGroupSelectionBounds() {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0;

        for (const idx of BoardState.selectedElementIndices) {
            const el = BoardState.elements[idx];
            if (!el) continue;
            const b = this.getBounds(el);
            minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
            maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
            count++;
        }

        for (const id of BoardState.selectedCardIds) {
            const c = BoardState.cards.find(item => item.id === id);
            if (!c) continue;
            const dom = document.querySelector(`[data-id="${id}"]`);
            const w = dom?.offsetWidth || c.width || 300, h = dom?.offsetHeight || c.height || 140;
            minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
            maxX = Math.max(maxX, c.x + w); maxY = Math.max(maxY, c.y + h);
            count++;
        }

        return count > 0 ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY, count } : null;
    }

    getResizeHandles(b) {
        return {
            nw: { x: b.x, y: b.y }, n: { x: b.x + b.w / 2, y: b.y }, ne: { x: b.x + b.w, y: b.y },
            e: { x: b.x + b.w, y: b.y + b.h / 2 }, se: { x: b.x + b.w, y: b.y + b.h },
            s: { x: b.x + b.w / 2, y: b.y + b.h }, sw: { x: b.x, y: b.y + b.h }, w: { x: b.x, y: b.y + b.h / 2 }
        };
    }

    hitResizeHandle(pos) {
        if (!BoardState.canDraw || BoardState.selectedElementIndices.size !== 1 || BoardState.selectedCardIds.size !== 0) return null;
        const [idx] = BoardState.selectedElementIndices;
        const el = BoardState.elements[idx];
        if (!el || el.type !== 'shape') return null;

        const b = this.getBounds(el), r = 9 / BoardState.camera.zoom;
        for (const [handle, pt] of Object.entries(this.getResizeHandles(b))) {
            if (Math.hypot(pos.x - pt.x, pos.y - pt.y) <= r) return { idx, handle, start: { ...b } };
        }
        return null;
    }

    hitElement(pos) {
        for (let i = BoardState.elements.length - 1; i >= 0; i--) {
            const el = BoardState.elements[i];
            if (el.type === 'path') {
                const tol = Math.max((el.size || 3) / 2 + 6 / BoardState.camera.zoom, 8 / BoardState.camera.zoom);
                if (el.points.some(p => Math.hypot(p.x - pos.x, p.y - pos.y) <= tol)) return i;
            } else {
                const b = this.getBounds(el);
                if (pos.x >= b.x && pos.x <= b.x + b.w && pos.y >= b.y && pos.y <= b.y + b.h) return i;
            }
        }
        return -1;
    }

    // Дробление длинных сегментов кисти на мелкие шаги для плавного объектного стирания
    appendSampledPoint(points, newPt) {
        const last = points[points.length - 1];
        if (!last) { points.push(newPt); return; }
        const dist = Math.hypot(newPt.x - last.x, newPt.y - last.y);
        if (dist > 3) {
            const steps = Math.floor(dist / 3);
            for (let i = 1; i <= steps; i++) {
                const t = (i * 3) / dist;
                points.push({ x: last.x + (newPt.x - last.x) * t, y: last.y + (newPt.y - last.y) * t });
            }
        }
        points.push(newPt);
    }

    // Непрерывное стирание вдоль траектории ластика с обновлением визуального кольца
    eraseSegment(fromPos, toPos) {
        if (!BoardState.canDraw) return;
        const r = Math.max(BoardState.size * 1.8, 6) / BoardState.camera.zoom;
        const dist = fromPos ? Math.hypot(toPos.x - fromPos.x, toPos.y - fromPos.y) : 0;
        const steps = Math.max(1, Math.ceil(dist / Math.max(r * 0.4, 2)));
        const samples = Array.from({ length: steps }, (_, s) => {
            const t = (s + 1) / steps;
            return fromPos ? { x: fromPos.x + (toPos.x - fromPos.x) * t, y: fromPos.y + (toPos.y - fromPos.y) * t } : toPos;
        });

        let changed = false;
        const next = [];

        for (const el of BoardState.elements) {
            if (el.type === 'path') {
                let seg = [], cut = false;
                const half = (el.size || 3) / 2;
                for (const p of el.points) {
                    if (samples.some(sp => Math.hypot(p.x - sp.x, p.y - sp.y) <= r + half)) {
                        cut = true;
                        if (seg.length >= 2) next.push({ ...el, points: seg });
                        seg = [];
                    } else seg.push(p);
                }
                if (cut) {
                    changed = true;
                    if (seg.length >= 2) next.push({ ...el, points: seg });
                } else next.push(el);
            } else {
                const b = this.getBounds(el);
                if (samples.some(sp => sp.x >= b.x - r && sp.x <= b.x + b.w + r && sp.y >= b.y - r && sp.y <= b.y + b.h + r)) changed = true;
                else next.push(el);
            }
        }

        if (changed) {
            BoardState.elements = next;
            BoardState.selectedElementIndices.clear();
            this.erasedDirty = true;
        }
        this.render();
    }

    // Пропускаем клики сквозь верхний canvas к карточкам, если под курсором нет рисунков или рамки выделения
    updatePassThrough(cx, cy) {
        if (this.mode || ['pen', 'eraser', 'shape', 'pan'].includes(BoardState.tool) || this.spacePressed) {
            this.canvas.style.pointerEvents = 'auto';
            return;
        }
        const pos = this.screenToWorld(cx, cy);
        const gBox = this.getGroupSelectionBounds();
        const inGroup = gBox && pos.x >= gBox.x && pos.x <= gBox.x + gBox.w && pos.y >= gBox.y && pos.y <= gBox.y + gBox.h;
        this.canvas.style.pointerEvents = (inGroup || this.hitResizeHandle(pos) || this.hitElement(pos) !== -1) ? 'auto' : 'none';
    }

    bindEvents() {
        window.addEventListener('resize', () => this.resize());
        this.workspace.addEventListener('contextmenu', e => e.preventDefault());

        // Горячие клавиши привязаны к физическому коду клавиши (e.code), поэтому работают в любой раскладке
        window.addEventListener('keydown', e => {
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
            if (e.code === 'Space') {
                e.preventDefault();
                this.spacePressed = true;
                this.workspace.classList.add('grabbing');
                this.canvas.style.pointerEvents = 'auto';
            }
            if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
                e.preventDefault();
                if (BoardState.undo()) this.render();
            }
            if (e.code === 'Delete' || e.code === 'Backspace') {
                e.preventDefault();
                if (BoardState.deleteSelected()) { this.render(); window.NodesManager.renderAll(); }
            }
        });

        window.addEventListener('keyup', e => {
            if (e.code === 'Space') { this.spacePressed = false; this.workspace.classList.remove('grabbing'); }
        });

        this.workspace.addEventListener('pointerdown', e => {
            if (this.pinch.dist > 0) return;
            const rect = this.canvas.getBoundingClientRect();
            this.pointerScreen = { x: e.clientX - rect.left, y: e.clientY - rect.top };

            // Панорамирование по ПКМ, средней кнопке, Пробелу или инструменту «Рука»
            if (e.button === 2 || e.button === 1 || this.spacePressed || BoardState.tool === 'pan') {
                this.mode = 'pan';
                this.startPan = { x: e.clientX - BoardState.camera.x, y: e.clientY - BoardState.camera.y };
                this.workspace.classList.add('grabbing');
                this.canvas.style.pointerEvents = 'auto';
                return;
            }

            if (e.button !== 0 || (e.target !== this.workspace && e.target !== this.canvas)) return;
            const pos = this.screenToWorld(e.clientX, e.clientY);

            if (BoardState.tool === 'select') {
                const rHit = this.hitResizeHandle(pos);
                if (rHit) { this.mode = 'resize'; this.resizeMeta = rHit; return; }

                const gBox = this.getGroupSelectionBounds();
                if (gBox && pos.x >= gBox.x && pos.x <= gBox.x + gBox.w && pos.y >= gBox.y && pos.y <= gBox.y + gBox.h) {
                    if (BoardState.canDraw) { this.mode = 'drag'; this.lastDragWorld = pos; }
                    return;
                }

                const hitIdx = this.hitElement(pos);
                if (hitIdx !== -1) {
                    if (!BoardState.selectedElementIndices.has(hitIdx)) {
                        if (!e.shiftKey) BoardState.clearSelection();
                        BoardState.selectedElementIndices.add(hitIdx);
                    }
                    if (BoardState.canDraw) { this.mode = 'drag'; this.lastDragWorld = pos; }
                    this.render();
                    window.NodesManager.renderAll();
                    return;
                }

                if (!e.shiftKey) BoardState.clearSelection();
                this.mode = 'select';
                this.selectionBox = { x1: pos.x, y1: pos.y, x2: pos.x, y2: pos.y };
                this.canvas.style.pointerEvents = 'auto';
                this.render();
                window.NodesManager.renderAll();
                return;
            }

            if (!BoardState.canDraw) return;

            if (BoardState.tool === 'card' || BoardState.tool === 'uml') {
                window.NodesManager.createCard(pos.x, pos.y, BoardState.tool === 'uml' ? 'uml' : 'markdown');
                return;
            }
            if (BoardState.tool === 'link') {
                window.NodesManager.createFreeConnection(pos.x, pos.y);
                return;
            }
            if (BoardState.tool === 'eraser') {
                this.mode = 'erase';
                this.lastEraseWorld = pos;
                this.eraseSegment(null, pos);
                return;
            }

            this.mode = 'draw';
            this.currentElement = BoardState.tool === 'pen'
                ? { type: 'path', color: BoardState.color, size: BoardState.size, points: [pos] }
                : {
                    type: 'shape', shapeType: BoardState.shapeType, strokeColor: BoardState.color,
                    strokeWidth: BoardState.size, fillColor: BoardState.shapeFillTransparent ? 'transparent' : BoardState.shapeFillColor,
                    x1: pos.x, y1: pos.y, x2: pos.x, y2: pos.y
                };
            this.render();
        });

        window.addEventListener('pointermove', e => {
            const rect = this.canvas.getBoundingClientRect();
            this.pointerScreen = { x: e.clientX - rect.left, y: e.clientY - rect.top };

            this.updatePassThrough(e.clientX, e.clientY);
            const pos = this.screenToWorld(e.clientX, e.clientY);
            window.BoardSync?.sendCursor(pos.x, pos.y);

            if (!this.mode || this.pinch.dist > 0) {
                if (['pen', 'eraser'].includes(BoardState.tool)) this.render();
                return;
            }

            if (this.mode === 'pan') {
                BoardState.camera.x = e.clientX - this.startPan.x;
                BoardState.camera.y = e.clientY - this.startPan.y;
                this.render();
                return;
            }

            if (this.mode === 'resize' && this.resizeMeta) {
                const { idx, handle, start } = this.resizeMeta;
                const el = BoardState.elements[idx];
                if (!el) return;
                el.x1 = handle.includes('w') ? pos.x : start.x;
                el.y1 = handle.includes('n') ? pos.y : start.y;
                el.x2 = handle.includes('e') ? pos.x : start.x + start.w;
                el.y2 = handle.includes('s') ? pos.y : start.y + start.h;
                this.render();
            } else if (this.mode === 'erase') {
                this.eraseSegment(this.lastEraseWorld, pos);
                this.lastEraseWorld = pos;
            } else if (this.mode === 'drag') {
                const dx = pos.x - this.lastDragWorld.x, dy = pos.y - this.lastDragWorld.y;
                this.lastDragWorld = pos;
                for (const i of BoardState.selectedElementIndices) {
                    const el = BoardState.elements[i];
                    if (el?.type === 'path') el.points.forEach(p => { p.x += dx; p.y += dy; });
                    else if (el) { el.x1 += dx; el.y1 += dy; el.x2 += dx; el.y2 += dy; }
                }
                for (const id of BoardState.selectedCardIds) {
                    const c = BoardState.cards.find(item => item.id === id);
                    if (c) { c.x = Math.round(c.x + dx); c.y = Math.round(c.y + dy); }
                }
                this.render();
                window.NodesManager.updateCardPositions();
            } else if (this.mode === 'select' && this.selectionBox) {
                this.selectionBox.x2 = pos.x;
                this.selectionBox.y2 = pos.y;
                this.render();
            } else if (this.mode === 'draw' && this.currentElement) {
                if (this.currentElement.type === 'path') this.appendSampledPoint(this.currentElement.points, pos);
                else { this.currentElement.x2 = pos.x; this.currentElement.y2 = pos.y; }
                this.render();
            }
        });

        window.addEventListener('pointerup', e => {
            if (!this.mode) return;
            const prevMode = this.mode;
            this.mode = null;
            this.lastEraseWorld = null;
            this.workspace.classList.remove('grabbing');

            if (prevMode === 'resize' || prevMode === 'drag') BoardState.save(true);
            if (prevMode === 'erase' && this.erasedDirty) { this.erasedDirty = false; BoardState.save(true); }
            if (prevMode === 'draw' && this.currentElement) {
                BoardState.addElement(this.currentElement);
                this.currentElement = null;
            }
            if (prevMode === 'select' && this.selectionBox) {
                const s = {
                    x: Math.min(this.selectionBox.x1, this.selectionBox.x2), y: Math.min(this.selectionBox.y1, this.selectionBox.y2),
                    w: Math.abs(this.selectionBox.x2 - this.selectionBox.x1), h: Math.abs(this.selectionBox.y2 - this.selectionBox.y1)
                };
                const hit = r => !(r.x > s.x + s.w || r.x + r.w < s.x || r.y > s.y + s.h || r.y + r.h < s.y);
                BoardState.elements.forEach((el, i) => { if (hit(this.getBounds(el))) BoardState.selectedElementIndices.add(i); });
                BoardState.cards.forEach(c => {
                    const dom = document.querySelector(`[data-id="${c.id}"]`);
                    if (hit({ x: c.x, y: c.y, w: dom?.offsetWidth || c.width || 300, h: dom?.offsetHeight || 150 })) BoardState.selectedCardIds.add(c.id);
                });
                this.selectionBox = null;
                window.NodesManager.renderAll();
            }
            this.render();
            this.updatePassThrough(e.clientX, e.clientY);
        });

        // Жест двумя пальцами (Pinch-to-Zoom и панорамирование на мобильных устройствах)
        this.workspace.addEventListener('touchstart', e => {
            if (e.touches.length === 2) {
                this.mode = null; this.currentElement = null; this.lastEraseWorld = null;
                const [t1, t2] = e.touches;
                this.pinch = {
                    dist: Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY),
                    zoom: BoardState.camera.zoom,
                    mid: { x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2 }
                };
            }
        }, { passive: true });

        window.addEventListener('touchmove', e => {
            if (e.touches.length === 2 && this.pinch.dist > 0) {
                const [t1, t2] = e.touches;
                const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
                const mid = { x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2 };
                const newZoom = Math.min(Math.max(this.pinch.zoom * (dist / this.pinch.dist), 0.2), 4);
                const wBefore = this.screenToWorld(this.pinch.mid.x, this.pinch.mid.y);

                BoardState.camera.zoom = newZoom;
                BoardState.camera.x = mid.x - wBefore.x * newZoom;
                BoardState.camera.y = mid.y - wBefore.y * newZoom;
                this.pinch.mid = mid;
                document.getElementById('zoom-level').textContent = `${Math.round(newZoom * 100)}%`;
                this.render();
            }
        }, { passive: true });

        window.addEventListener('touchend', e => { if (e.touches.length < 2) this.pinch.dist = 0; });

        this.workspace.addEventListener('wheel', e => {
            const body = e.target.closest('.card-body');
            if (body && body.scrollHeight > body.clientHeight && !e.ctrlKey) return;
            e.preventDefault();
            const newZoom = Math.min(Math.max(BoardState.camera.zoom * (e.deltaY < 0 ? 1.1 : 0.9), 0.2), 4);
            const mw = this.screenToWorld(e.clientX, e.clientY);
            BoardState.camera.zoom = newZoom;
            BoardState.camera.x = e.clientX - mw.x * newZoom;
            BoardState.camera.y = e.clientY - mw.y * newZoom;
            document.getElementById('zoom-level').textContent = `${Math.round(newZoom * 100)}%`;
            this.render();
        }, { passive: false });
    }

    drawElement(el) {
        const ctx = this.ctx;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (el.type === 'path' && el.points.length >= 2) {
            ctx.strokeStyle = el.color;
            ctx.lineWidth = el.size;
            ctx.beginPath();
            ctx.moveTo(el.points[0].x, el.points[0].y);
            el.points.slice(1).forEach(p => ctx.lineTo(p.x, p.y));
            ctx.stroke();
        } else if (el.type === 'shape') {
            const { x1, y1, x2, y2, shapeType } = el;
            ctx.beginPath();
            if (shapeType === 'rect') ctx.rect(x1, y1, x2 - x1, y2 - y1);
            else if (shapeType === 'circle') {
                const rx = Math.abs(x2 - x1) / 2, ry = Math.abs(y2 - y1) / 2;
                ctx.ellipse(Math.min(x1, x2) + rx, Math.min(y1, y2) + ry, rx, ry, 0, 0, Math.PI * 2);
            } else if (shapeType === 'triangle') {
                ctx.moveTo((x1 + x2) / 2, y1); ctx.lineTo(x2, y2); ctx.lineTo(x1, y2); ctx.closePath();
            } else if (shapeType === 'right_triangle') {
                ctx.moveTo(x1, y1); ctx.lineTo(x1, y2); ctx.lineTo(x2, y2); ctx.closePath();
            } else if (shapeType === 'diamond') {
                const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
                ctx.moveTo(mx, y1); ctx.lineTo(x2, my); ctx.lineTo(mx, y2); ctx.lineTo(x1, my); ctx.closePath();
            }
            if (el.fillColor && el.fillColor !== 'transparent') { ctx.fillStyle = el.fillColor; ctx.fill(); }
            if (el.strokeWidth > 0) { ctx.strokeStyle = el.strokeColor; ctx.lineWidth = el.strokeWidth; ctx.stroke(); }
        }
        ctx.restore();
    }

    render() {
        const { x, y, zoom } = BoardState.camera;
        const step = 40 * zoom;
        this.gridCtx.clearRect(0, 0, this.gridCanvas.width, this.gridCanvas.height);
        if (step >= 8) {
            this.gridCtx.strokeStyle = '#e2e8f0';
            this.gridCtx.beginPath();
            for (let gx = x % step; gx < this.gridCanvas.width; gx += step) { this.gridCtx.moveTo(gx, 0); this.gridCtx.lineTo(gx, this.gridCanvas.height); }
            for (let gy = y % step; gy < this.gridCanvas.height; gy += step) { this.gridCtx.moveTo(0, gy); this.gridCtx.lineTo(this.gridCanvas.width, gy); }
            this.gridCtx.stroke();
        }

        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.ctx.save();
        this.ctx.translate(x, y);
        this.ctx.scale(zoom, zoom);

        BoardState.elements.forEach(el => this.drawElement(el));
        if (this.currentElement) this.drawElement(this.currentElement);

        // Отрисовка общей рамки группы или ручек изменения размера для одной фигуры
        const gBox = this.getGroupSelectionBounds();
        if (gBox) {
            this.ctx.save();
            this.ctx.strokeStyle = '#2563eb';
            this.ctx.lineWidth = 1.5 / zoom;
            this.ctx.setLineDash([5 / zoom, 4 / zoom]);
            if (gBox.count > 1) {
                this.ctx.fillStyle = 'rgba(37, 99, 235, 0.05)';
                this.ctx.fillRect(gBox.x - 6 / zoom, gBox.y - 6 / zoom, gBox.w + 12 / zoom, gBox.h + 12 / zoom);
                this.ctx.strokeRect(gBox.x - 6 / zoom, gBox.y - 6 / zoom, gBox.w + 12 / zoom, gBox.h + 12 / zoom);
            } else if (BoardState.selectedElementIndices.size === 1) {
                this.ctx.strokeRect(gBox.x, gBox.y, gBox.w, gBox.h);
                const [idx] = BoardState.selectedElementIndices;
                if (BoardState.elements[idx]?.type === 'shape' && BoardState.canDraw) {
                    this.ctx.setLineDash([]);
                    this.ctx.fillStyle = '#fff';
                    const r = 5 / zoom;
                    Object.values(this.getResizeHandles(gBox)).forEach(pt => {
                        this.ctx.fillRect(pt.x - r, pt.y - r, r * 2, r * 2);
                        this.ctx.strokeRect(pt.x - r, pt.y - r, r * 2, r * 2);
                    });
                }
            }
            this.ctx.restore();
        }

        if (this.selectionBox) {
            const { x1, y1, x2, y2 } = this.selectionBox;
            this.ctx.strokeStyle = '#2563eb';
            this.ctx.lineWidth = 1.5 / zoom;
            this.ctx.fillStyle = 'rgba(37, 99, 235, 0.1)';
            this.ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
            this.ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        }

        this.ctx.restore();

        // Индикатор радиуса кисти и ластика под курсором
        if (this.pointerScreen && BoardState.canDraw && ['pen', 'eraser'].includes(BoardState.tool)) {
            const isEraser = BoardState.tool === 'eraser';
            const r = isEraser ? Math.max(BoardState.size * 1.8, 6) : Math.max((BoardState.size * zoom) / 2, 3);
            this.ctx.save();
            this.ctx.beginPath();
            this.ctx.arc(this.pointerScreen.x, this.pointerScreen.y, r, 0, Math.PI * 2);
            this.ctx.strokeStyle = isEraser ? '#ef4444' : BoardState.color;
            this.ctx.lineWidth = 1.5;
            if (isEraser) {
                this.ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
                this.ctx.fill();
            }
            this.ctx.stroke();
            this.ctx.restore();
        }

        window.NodesManager?.syncCamera();
        window.BoardSync?.renderRemoteCursors();
    }
}
