// WebSocket-клиент для синхронизации состояния доски, прав доступа и живых курсоров
window.BoardSync = {
    ws: null,
    isConnected: false,
    boardInstance: null,
    remoteCursors: new Map(),
    lastCursorSent: 0,
    cursorColors: ['#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2'],

    init(boardInstance) {
        this.boardInstance = boardInstance;
        this.connect();
        // Фоновый авто-реконнект каждые 3 секунды (позволяет подхватить перезапуск сервера без F5)
        setInterval(() => { if (!this.isConnected) this.connect(); }, 3000);
    },

    getUserName() {
        if (BoardState.isLocalHost()) return 'ВЛАДЕЛЕЦ';
        let n = sessionStorage.getItem('eduboard_username');
        if (!n) {
            n = prompt('Введите ваше имя для подключения к доске:', '') || 'Участник';
            sessionStorage.setItem('eduboard_username', n);
        }
        return n;
    },

    connect() {
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = `${proto}//${window.location.host || 'localhost:8000'}/ws?name=${encodeURIComponent(this.getUserName())}`;

        try {
            this.ws = new WebSocket(url);

            this.ws.onopen = () => {
                this.isConnected = true;
                // Если владелец правил доску в офлайне — выгружаем свежую версию на сервер при переподключении
                if (BoardState.isOwner && BoardState.dirtyOffline) {
                    BoardState.dirtyOffline = false;
                    BoardState.save(true);
                }
            };

            this.ws.onmessage = e => {
                const msg = JSON.parse(e.data);

                if (msg.type === 'access_info') {
                    BoardState.setPermissions(msg.is_owner, msg.can_draw);
                    this.updateBadge(true, msg.name, msg.can_draw);
                    if (!msg.can_draw) this.lastCursorSent = 0;
                } else if (msg.type === 'sync_state' && msg.payload) {
                    if (BoardState.isOwner && BoardState.dirtyOffline) return;
                    Object.assign(BoardState, { elements: msg.payload.elements || [], cards: msg.payload.cards || [], connections: msg.payload.connections || [] });
                    BoardState.save(false);
                    this.boardInstance.render();
                    window.NodesManager.renderAll();
                } else if (msg.type === 'cursor_move') {
                    const ex = this.remoteCursors.get(msg.client_id);
                    const color = ex?.color || this.cursorColors[this.remoteCursors.size % this.cursorColors.length];
                    this.remoteCursors.set(msg.client_id, { name: msg.name, x: msg.x, y: msg.y, color });
                    this.renderRemoteCursors();
                } else if (msg.type === 'cursor_hide') {
                    this.remoteCursors.delete(msg.client_id);
                    this.renderRemoteCursors();
                } else if (msg.type === 'banned') {
                    alert(msg.reason || 'Доступ запрещён');
                }
            };

            this.ws.onclose = this.ws.onerror = () => {
                this.isConnected = false;
                this.remoteCursors.clear();
                this.renderRemoteCursors();
                BoardState.setPermissions(BoardState.isOwner, BoardState.isOwner);
                this.updateBadge(false);
            };
        } catch {
            this.updateBadge(false);
        }
    },

    sendFullState() {
        if (this.isConnected && BoardState.canDraw && this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
                type: 'update_state',
                payload: { elements: BoardState.elements, cards: BoardState.cards, connections: BoardState.connections }
            }));
        }
    },

    // Отправка координат курсора с троттлингом (~22 FPS), только если разрешено редактирование
    sendCursor(wx, wy) {
        if (!this.isConnected || !BoardState.canDraw || this.ws?.readyState !== WebSocket.OPEN) return;
        const now = Date.now();
        if (now - this.lastCursorSent < 45) return;
        this.lastCursorSent = now;
        this.ws.send(JSON.stringify({ type: 'cursor_move', x: Math.round(wx), y: Math.round(wy) }));
    },

    renderRemoteCursors() {
        const layer = document.getElementById('cursors-layer');
        if (!layer) return;
        layer.innerHTML = '';
        const { x: cx, y: cy, zoom } = BoardState.camera;

        this.remoteCursors.forEach(c => {
            const el = Object.assign(document.createElement('div'), { className: 'remote-cursor' });
            el.style.left = `${c.x * zoom + cx}px`;
            el.style.top = `${c.y * zoom + cy}px`;
            el.innerHTML = `<div class="remote-cursor-arrow" style="border-bottom-color:${c.color}"></div><div class="remote-cursor-tag" style="background:${c.color}">${c.name}</div>`;
            layer.appendChild(el);
        });
    },

    updateBadge(online, user = '', canDraw = true) {
        const badge = document.getElementById('connection-status');
        if (!badge) return;
        badge.textContent = online
            ? `Online • ${user} (${canDraw ? 'Редактирование' : 'Только просмотр'})`
            : (BoardState.isOwner ? 'Offline (Local Owner)' : 'Offline (Нет связи)');
        badge.className = `badge ${online && canDraw ? 'online' : 'offline'}`;
    }
};
