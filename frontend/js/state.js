// Управление единым состоянием доски, правами доступа, выделением и локальным хранилищем
const BoardState = {
    tool: 'select',
    color: '#2563eb',
    size: 3,

    // Настройки геометрических фигур
    shapeType: 'rect',
    shapeFillColor: '#dbeafe',
    shapeFillTransparent: true,

    // Роль и права доступа текущего пользователя (обновляются сервером по WebSocket)
    isOwner: false,
    canDraw: true,
    dirtyOffline: false,

    camera: { x: 0, y: 0, zoom: 1 },
    elements: [],
    cards: [],
    connections: [],

    // Состояние выделения для групповых операций и настройки стрелок
    selectedElementIndices: new Set(),
    selectedCardIds: new Set(),
    selectedConnectionId: null,

    savedColors: ['#0f172a', '#2563eb', '#16a34a', '#dc2626', '#eab308', '#9333ea'],

    isLocalHost() {
        const h = window.location.hostname;
        return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('eduboard.local');
    },

    init() {
        // Офлайн-кеш (Service Worker) и постоянное локальное хранилище активны только для ВЛАДЕЛЬЦА
        this.isOwner = this.isLocalHost();
        if (this.isOwner && 'serviceWorker' in navigator) {
            navigator.serviceWorker.register('/sw.js').catch(() => {});
        }

        if (this.isOwner) {
            const raw = localStorage.getItem('eduboard_owner_state');
            if (raw) {
                try {
                    const p = JSON.parse(raw);
                    Object.assign(this, { elements: p.elements || [], cards: p.cards || [], connections: p.connections || [], dirtyOffline: !!p.dirtyOffline });
                    if (p.savedColors) this.savedColors = p.savedColors;
                } catch {}
            }
        }
    },

    // Применение прав доступа к интерфейсу (блокировка инструментов при режиме чтения)
    setPermissions(isOwner, canDraw) {
        this.isOwner = isOwner;
        this.canDraw = canDraw;
        document.body.classList.toggle('read-only-mode', !canDraw);

        if (!canDraw) {
            this.clearSelection();
            document.querySelector('[data-tool="pan"]')?.click();
        }
    },

    save(broadcast = true) {
        if (this.isOwner) {
            // Если владелец правит доску при выключенном бэкенде — помечаем изменения для последующей выгрузки
            if (broadcast && !window.BoardSync?.isConnected) this.dirtyOffline = true;
            try {
                localStorage.setItem('eduboard_owner_state', JSON.stringify({
                    elements: this.elements,
                    cards: this.cards,
                    connections: this.connections,
                    savedColors: this.savedColors,
                    dirtyOffline: this.dirtyOffline
                }));
            } catch {}
        }

        if (broadcast && this.canDraw && window.BoardSync) {
            window.BoardSync.sendFullState();
        }
    },

    // Формирование переносимого файла .eduboard
    exportData() {
        return {
            app: 'EduBoard',
            version: '3.0',
            exportedAt: new Date().toISOString(),
            camera: this.camera,
            elements: this.elements,
            cards: this.cards,
            connections: this.connections
        };
    },

    // Загрузка состояния доски из файла .eduboard
    importData(data, broadcast = true) {
        if (!data || !Array.isArray(data.elements)) throw new Error('Некорректный формат файла доски');
        Object.assign(this, { elements: data.elements || [], cards: data.cards || [], connections: data.connections || [] });
        if (data.camera) this.camera = data.camera;
        this.clearSelection();
        this.save(broadcast);
    },

    addElement(el) {
        if (!this.canDraw) return;
        this.elements.push(el);
        this.save(true);
    },

    // Отмена последнего нарисованного штриха или фигуры (Ctrl+Z)
    undo() {
        if (!this.canDraw || !this.elements.length) return false;
        this.elements.pop();
        this.selectedElementIndices.clear();
        this.save(true);
        return true;
    },

    // Удаление всех выделенных объектов (штрихов, фигур, карточек и связанной стрелки)
    deleteSelected() {
        if (!this.canDraw) return false;
        let changed = false;

        if (this.selectedElementIndices.size > 0) {
            this.elements = this.elements.filter((_, i) => !this.selectedElementIndices.has(i));
            this.selectedElementIndices.clear();
            changed = true;
        }
        if (this.selectedCardIds.size > 0) {
            this.cards = this.cards.filter(c => !this.selectedCardIds.has(c.id));
            this.connections = this.connections.filter(cn => !this.selectedCardIds.has(cn.fromId) && !this.selectedCardIds.has(cn.toId));
            this.selectedCardIds.clear();
            changed = true;
        }
        if (this.selectedConnectionId) {
            this.connections = this.connections.filter(cn => cn.id !== this.selectedConnectionId);
            this.selectedConnectionId = null;
            window.updateLinkSettingsUI?.();
            changed = true;
        }

        if (changed) this.save(true);
        return changed;
    },

    clearSelection() {
        this.selectedElementIndices.clear();
        this.selectedCardIds.clear();
        this.selectedConnectionId = null;
        window.updateLinkSettingsUI?.();
    },

    clear() {
        if (!this.canDraw) return;
        Object.assign(this, { elements: [], cards: [], connections: [] });
        this.clearSelection();
        this.save(true);
    }
};
