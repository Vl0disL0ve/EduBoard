import asyncio
import json
import sqlite3
import threading
import tkinter as tk
from pathlib import Path
from tkinter import messagebox, ttk
from typing import Dict, Set

import uvicorn
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from mdns_service import MDNSAdvertiser

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
DB_PATH = Path(__file__).resolve().parent / "eduboard.db"
ROOM_ID = "main_board"

mdns = MDNSAdvertiser(port=8000, prefix="")
server_loop: asyncio.AbstractEventLoop | None = None


def is_host_ip(ip: str) -> bool:
    """Проверяет, принадлежит ли IP текущей машине владельца (включая mDNS, LAN, Radmin и ZeroTier)."""
    return ip in mdns.get_local_ips()


def init_db():
    """Создаёт таблицу хранения состояния доски в SQLite, если она ещё не существует."""
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS boards (room_id TEXT PRIMARY KEY, state_json TEXT NOT NULL)")


def load_board_state() -> dict:
    """Загружает последнее сохранённое состояние доски из локальной БД."""
    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute("SELECT state_json FROM boards WHERE room_id = ?", (ROOM_ID,)).fetchone()
        return json.loads(row[0]) if row else {"elements": [], "cards": [], "connections": []}


def save_board_state(state: dict):
    """Сохраняет актуальное JSON-состояние доски (рисунки, карточки, связи) в SQLite."""
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            "INSERT OR REPLACE INTO boards (room_id, state_json) VALUES (?, ?)",
            (ROOM_ID, json.dumps(state, ensure_ascii=False)),
        )


class AccessControlManager:
    """
    Управляет правами доступа участников, чёрным списком IP и рассылкой событий по WebSocket.
    """

    def __init__(self):
        # По умолчанию новые участники заходят в режиме «Только чтение» (режим лекции)
        self.auto_grant_draw: bool = False
        self.banned_ips: Set[str] = set()
        self.clients: Dict[str, dict] = {
            "127.0.0.1": {"name": "ВЛАДЕЛЕЦ", "can_draw": True, "is_owner": True, "online": False}
        }
        # Карта активных сокетов: ws -> {"ip": str, "id": str}
        self.active_sockets: Dict[WebSocket, dict] = {}

    def register_client(self, ip: str, requested_name: str) -> dict:
        """Регистрирует участника по IP или автоматически определяет хоста как ВЛАДЕЛЬЦА."""
        if is_host_ip(ip):
            for k in [k for k, v in self.clients.items() if v.get("is_owner") and k != ip]:
                self.clients.pop(k, None)
            self.clients[ip] = {"name": "ВЛАДЕЛЕЦ", "can_draw": True, "is_owner": True, "online": True}
            return self.clients[ip]

        clean = (requested_name or "Гость").strip()[:24]
        if ip not in self.clients:
            self.clients[ip] = {"name": clean, "can_draw": self.auto_grant_draw, "is_owner": False, "online": True}
        else:
            if requested_name and requested_name.strip():
                self.clients[ip]["name"] = clean
            self.clients[ip]["online"] = True

        return self.clients[ip]

    async def notify_ip_permissions(self, ip: str):
        """Мгновенно уведомляет все вкладки участника об изменении его прав на рисование."""
        info = self.clients.get(ip)
        if not info:
            return
        for ws, m in list(self.active_sockets.items()):
            if m["ip"] == ip:
                await ws.send_json({
                    "type": "access_info",
                    "name": info["name"],
                    "is_owner": info["is_owner"],
                    "can_draw": info["can_draw"],
                })
                # Если право редактирования забрали — скрываем курсор этого участника у остальных
                if not info["can_draw"]:
                    await self.broadcast({"type": "cursor_hide", "client_id": m["id"]}, exclude=ws)

    async def kick_banned_ip(self, ip: str):
        """Принудительно разрывает WebSocket-соединение с заблокированным IP."""
        for ws, m in list(self.active_sockets.items()):
            if m["ip"] == ip:
                await ws.send_json({"type": "banned", "reason": "Ваш IP заблокирован владельцем доски"})
                await self.broadcast({"type": "cursor_hide", "client_id": m["id"]}, exclude=ws)
                await ws.close(code=4003)

    async def broadcast(self, message: dict, exclude: WebSocket | None = None):
        """Рассылает JSON-сообщение всем подключённым клиентам, кроме отправителя."""
        for ws in list(self.active_sockets.keys()):
            if ws is not exclude:
                try:
                    await ws.send_json(message)
                except Exception:
                    pass


acl = AccessControlManager()
init_db()
app = FastAPI(title="EduBoard Self-Hosted Server")


@app.middleware("http")
async def block_banned_ips(request: Request, call_next):
    """Блокирует любые HTTP-запросы с IP-адресов, внесённых владельцем в чёрный список."""
    ip = request.client.host if request.client else ""
    if ip in acl.banned_ips and not is_host_ip(ip):
        raise HTTPException(status_code=403, detail="Ваш IP заблокирован владельцем сервера")
    return await call_next(request)


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket, name: str = ""):
    """Основной канал синхронизации состояния доски и живых курсоров в реальном времени."""
    ip = websocket.client.host if websocket.client else "unknown"
    if ip in acl.banned_ips and not is_host_ip(ip):
        await websocket.close(code=4003)
        return

    await websocket.accept()
    user = acl.register_client(ip, name)
    cid = f"{ip}_{id(websocket)}"
    acl.active_sockets[websocket] = {"ip": ip, "id": cid}

    # Передаём клиенту его права и текущее состояние доски из SQLite
    await websocket.send_json({
        "type": "access_info",
        "name": user["name"],
        "is_owner": user["is_owner"],
        "can_draw": user["can_draw"],
    })
    await websocket.send_json({"type": "sync_state", "payload": load_board_state()})

    try:
        while True:
            data = await websocket.receive_json()
            t = data.get("type")
            perms = acl.clients.get(ip, {})

            if t == "update_state" and "payload" in data:
                # Серверная валидация прав: зрители в режиме чтения не могут менять доску
                if not perms.get("can_draw", False):
                    continue
                save_board_state(data["payload"])
                await acl.broadcast({"type": "sync_state", "payload": data["payload"]}, exclude=websocket)

            elif t == "cursor_move":
                # Транслируем координаты курсора только если у участника есть право редактирования
                if not perms.get("can_draw", False):
                    continue
                await acl.broadcast(
                    {"type": "cursor_move", "client_id": cid, "name": perms.get("name", "Участник"), "x": data.get("x", 0), "y": data.get("y", 0)},
                    exclude=websocket,
                )
    except WebSocketDisconnect:
        meta = acl.active_sockets.pop(websocket, None)
        if meta:
            await acl.broadcast({"type": "cursor_hide", "client_id": meta["id"]}, exclude=websocket)
        if ip in acl.clients:
            acl.clients[ip]["online"] = any(m["ip"] == ip for m in acl.active_sockets.values())


# Раздача статических файлов фронтенда (включая Service Worker для офлайн-кеша владельца)
app.mount("/css", StaticFiles(directory=FRONTEND_DIR / "css"), name="css")
app.mount("/js", StaticFiles(directory=FRONTEND_DIR / "js"), name="js")


@app.get("/sw.js")
async def serve_sw():
    return FileResponse(FRONTEND_DIR / "sw.js", media_type="application/javascript")


@app.get("/")
async def serve_index():
    return FileResponse(FRONTEND_DIR / "index.html")


def run_backend_server():
    """Запускает цикл asyncio, mDNS-вещание и веб-сервер Uvicorn в фоновом потоке."""
    global server_loop
    server_loop = asyncio.new_event_loop()
    asyncio.set_event_loop(server_loop)
    mdns.start()

    srv = uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=8000, log_level="warning"))
    # Отключаем перехват сигналов ОС, так как Uvicorn работает в дочернем потоке, а не в главном
    srv.install_signal_handlers = lambda: None
    try:
        server_loop.run_until_complete(srv.serve())
    finally:
        mdns.stop()


class ServerHostGUI:
    """Нативное окно управления сервером для ВЛАДЕЛЬЦА (смена домена mDNS, права IP, блокировки)."""

    def __init__(self, root: tk.Tk):
        self.root = root
        self.root.title("EduBoard Server — Панель Владельца")
        self.root.geometry("760x540")
        self.root.configure(padx=14, pady=14)
        self.build_ui()
        self.refresh_ui()

    def build_ui(self):
        # 1. Настройка поддомена mDNS ({name}_eduboard.local)
        dns_frame = ttk.LabelFrame(self.root, text="🌐 Локальный домен (mDNS)", padding=10)
        dns_frame.pack(fill="x", pady=(0, 10))

        row = ttk.Frame(dns_frame)
        row.pack(fill="x")
        ttk.Label(row, text="Поддомен:").pack(side="left")

        self.prefix_var = tk.StringVar(value="")
        ttk.Entry(row, textvariable=self.prefix_var, width=18).pack(side="left", padx=6)
        ttk.Label(row, text="_eduboard.local:8000").pack(side="left", padx=(0, 10))
        ttk.Button(row, text="Применить домен", command=self.apply_domain).pack(side="left")

        self.active_url_var = tk.StringVar(value=f"Активный адрес: {mdns.get_url()}")
        ttk.Label(dns_frame, textvariable=self.active_url_var, foreground="#2563eb", font=("Consolas", 10, "bold")).pack(anchor="w", pady=(8, 0))

        # 2. Политика доступа по умолчанию
        cfg_frame = ttk.LabelFrame(self.root, text="⚙️ Политика доступа", padding=10)
        cfg_frame.pack(fill="x", pady=(0, 10))

        self.auto_draw_var = tk.BooleanVar(value=acl.auto_grant_draw)
        ttk.Checkbutton(
            cfg_frame,
            text="Автовыдача прав на рисование новым участникам (по умолчанию выключено — режим лекции)",
            variable=self.auto_draw_var,
            command=lambda: setattr(acl, "auto_grant_draw", self.auto_draw_var.get()),
        ).pack(anchor="w")

        # 3. Таблица подключённых участников
        usr_frame = ttk.LabelFrame(self.root, text="👥 Участники доски (привязка по IP)", padding=10)
        usr_frame.pack(fill="both", expand=True, pady=(0, 10))

        self.tree = ttk.Treeview(usr_frame, columns=("ip", "name", "role", "can_draw", "status"), show="headings", height=8)
        for col, title, w in [("ip", "IP-адрес", 130), ("name", "Имя", 160), ("role", "Роль", 110), ("can_draw", "Права", 120), ("status", "Статус", 90)]:
            self.tree.heading(col, text=title)
            self.tree.column(col, width=w)
        self.tree.pack(fill="both", expand=True)

        btns = ttk.Frame(usr_frame)
        btns.pack(fill="x", pady=(8, 0))
        ttk.Button(btns, text="✏️ Выдать / Забрать право рисовать", command=self.toggle_selected_draw).pack(side="left", padx=(0, 8))
        ttk.Button(btns, text="⛔ Заблокировать IP", command=self.ban_selected_ip).pack(side="left")

        # 4. Чёрный список заблокированных IP
        ban_frame = ttk.LabelFrame(self.root, text="🚫 Заблокированные IP-адреса", padding=10)
        ban_frame.pack(fill="x")

        self.banned_listbox = tk.Listbox(ban_frame, height=3, font=("Consolas", 10))
        self.banned_listbox.pack(side="left", fill="x", expand=True, padx=(0, 8))
        ttk.Button(ban_frame, text="✅ Разблокировать", command=self.unban_selected_ip).pack(side="right")

    def apply_domain(self):
        mdns.start(self.prefix_var.get())
        self.prefix_var.set(mdns.prefix)
        self.active_url_var.set(f"Активный адрес: {mdns.get_url()}")

    def get_selected_ip(self) -> str | None:
        sel = self.tree.selection()
        if not sel:
            messagebox.showinfo("Выбор участника", "Выберите участника в таблице.")
            return None
        return str(self.tree.item(sel[0])["values"][0])

    def toggle_selected_draw(self):
        ip = self.get_selected_ip()
        if not ip:
            return
        if is_host_ip(ip):
            messagebox.showwarning("Владелец", "Нельзя изменить права ВЛАДЕЛЬЦА доски.")
            return
        if ip in acl.clients:
            acl.clients[ip]["can_draw"] = not acl.clients[ip]["can_draw"]
            if server_loop:
                asyncio.run_coroutine_threadsafe(acl.notify_ip_permissions(ip), server_loop)
            self.update_tables()

    def ban_selected_ip(self):
        ip = self.get_selected_ip()
        if not ip:
            return
        if is_host_ip(ip):
            messagebox.showwarning("Владелец", "Нельзя заблокировать ВЛАДЕЛЬЦА доски.")
            return
        if messagebox.askyesno("Блокировка", f"Заблокировать IP {ip}?"):
            acl.banned_ips.add(ip)
            acl.clients.pop(ip, None)
            if server_loop:
                asyncio.run_coroutine_threadsafe(acl.kick_banned_ip(ip), server_loop)
            self.update_tables()

    def unban_selected_ip(self):
        sel = self.banned_listbox.curselection()
        if sel:
            acl.banned_ips.discard(self.banned_listbox.get(sel[0]))
            self.update_tables()

    def update_tables(self):
        selected = [str(self.tree.item(i)["values"][0]) for i in self.tree.selection()]
        self.tree.delete(*self.tree.get_children())

        for ip, info in list(acl.clients.items()):
            vals = (
                ip,
                info["name"],
                "ВЛАДЕЛЕЦ" if info["is_owner"] else "Участник",
                "Редактирование" if info["can_draw"] else "Только чтение",
                "В сети" if info["online"] else "Офлайн",
            )
            rid = self.tree.insert("", "end", values=vals)
            if ip in selected:
                self.tree.selection_add(rid)

        self.banned_listbox.delete(0, tk.END)
        for ip in sorted(acl.banned_ips):
            self.banned_listbox.insert(tk.END, ip)

    def refresh_ui(self):
        self.update_tables()
        self.root.after(1500, self.refresh_ui)


if __name__ == "__main__":
    threading.Thread(target=run_backend_server, daemon=True).start()
    root = tk.Tk()
    ServerHostGUI(root)
    root.mainloop()
