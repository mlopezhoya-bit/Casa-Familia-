#!/usr/bin/env python3
"""
Serveur pour l'application familiale de gestion des tâches ménagères.
Utilise PostgreSQL si DATABASE_URL est défini (idéal pour Render/Neon),
sinon SQLite en local sans aucune dépendance externe.
"""

import json
import os
import socket
import sqlite3
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
DB_PATH = os.environ.get("DB_PATH", os.path.join(BASE_DIR, "chores.db"))
DATABASE_URL = os.environ.get("DATABASE_URL", "").strip()

if DATABASE_URL:
    import psycopg2
    import psycopg2.extras


class DBConnection:
    """Enveloppe unifiée pour SQLite et PostgreSQL."""

    def __init__(self):
        self.is_pg = bool(DATABASE_URL)
        if self.is_pg:
            url = DATABASE_URL
            if url.startswith("postgres://"):
                url = "postgresql://" + url[len("postgres://") :]
            self.conn = psycopg2.connect(url, cursor_factory=psycopg2.extras.RealDictCursor)
        else:
            self.conn = sqlite3.connect(DB_PATH)
            self.conn.row_factory = sqlite3.Row
            self.conn.execute("PRAGMA foreign_keys = ON")

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        if exc_type is None:
            self.conn.commit()
        else:
            self.conn.rollback()
        self.conn.close()

    def _prep(self, sql):
        return sql.replace("?", "%s") if self.is_pg else sql

    def execute(self, sql, params=()):
        cur = self.conn.cursor()
        cur.execute(self._prep(sql), params)
        return cur

    def executemany(self, sql, seq):
        cur = self.conn.cursor()
        cur.executemany(self._prep(sql), seq)
        return cur

    def fetchone(self, sql, params=()):
        row = self.execute(sql, params).fetchone()
        return dict(row) if row is not None else None

    def fetchall(self, sql, params=()):
        return [dict(r) for r in self.execute(sql, params).fetchall()]

    def insert_returning_id(self, sql, params=()):
        if self.is_pg:
            row = self.execute(sql + " RETURNING id", params).fetchone()
            return row["id"]
        cur = self.execute(sql, params)
        return cur.lastrowid


def get_conn():
    return DBConnection()


def init_db():
    pk = "SERIAL PRIMARY KEY" if DATABASE_URL else "INTEGER PRIMARY KEY AUTOINCREMENT"
    with get_conn() as db:
        db.execute(
            f"""
            CREATE TABLE IF NOT EXISTS members (
                id {pk},
                name TEXT NOT NULL,
                avatar TEXT NOT NULL DEFAULT '🧑',
                color TEXT NOT NULL DEFAULT '#2F6F5E',
                points INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            )
            """
        )
        db.execute(
            f"""
            CREATE TABLE IF NOT EXISTS chores (
                id {pk},
                title TEXT NOT NULL,
                room TEXT NOT NULL DEFAULT 'Général',
                frequency TEXT NOT NULL DEFAULT 'once',
                points INTEGER NOT NULL DEFAULT 10,
                assigned_to INTEGER REFERENCES members(id) ON DELETE SET NULL,
                due_date TEXT,
                completed INTEGER NOT NULL DEFAULT 0,
                completed_by INTEGER REFERENCES members(id) ON DELETE SET NULL,
                completed_at TEXT,
                created_at TEXT NOT NULL
            )
            """
        )
        db.execute(
            f"""
            CREATE TABLE IF NOT EXISTS history (
                id {pk},
                chore_id INTEGER,
                chore_title TEXT NOT NULL,
                room TEXT NOT NULL,
                member_id INTEGER,
                member_name TEXT NOT NULL,
                points INTEGER NOT NULL DEFAULT 0,
                completed_at TEXT NOT NULL
            )
            """
        )

        row = db.fetchone("SELECT COUNT(*) AS cnt FROM members")
        if row["cnt"] == 0:
            now = datetime.now().isoformat(timespec="seconds")
            today = date.today().isoformat()
            tomorrow = (date.today() + timedelta(days=1)).isoformat()

            members_seed = [
                ("Maman", "👩", "#D96B43", 30, now),
                ("Papa", "👨", "#2F6F5E", 25, now),
                ("Léa", "👧", "#D99B26", 40, now),
                ("Léo", "👦", "#3B6FB6", 20, now),
            ]
            db.executemany(
                "INSERT INTO members (name, avatar, color, points, created_at) VALUES (?, ?, ?, ?, ?)",
                members_seed,
            )

            chores_seed = [
                ("Vider le lave-vaisselle", "Cuisine", "daily", 15, 3, today, 0, None, None, now),
                ("Sortir les poubelles", "Extérieur", "weekly", 20, 2, today, 0, None, None, now),
                ("Passer l'aspirateur au salon", "Salon", "weekly", 25, 1, tomorrow, 0, None, None, now),
                ("Ranger les jouets et le bureau", "Chambres", "daily", 10, 4, today, 0, None, None, now),
                ("Nettoyer le lavabo et le miroir", "Salle de bain", "weekly", 20, None, tomorrow, 0, None, None, now),
                ("Arroser les plantes", "Salon", "weekly", 10, 3, today, 1, 3, now, now),
            ]
            db.executemany(
                """
                INSERT INTO chores
                    (title, room, frequency, points, assigned_to, due_date, completed, completed_by, completed_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                chores_seed,
            )

            db.execute(
                """
                INSERT INTO history (chore_id, chore_title, room, member_id, member_name, points, completed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (6, "Arroser les plantes", "Salon", 3, "Léa", 10, now),
            )


def refresh_recurring_chores(db):
    """Réinitialise automatiquement les tâches récurrentes dont le cycle est passé."""
    today = date.today()
    rows = db.fetchall(
        "SELECT id, frequency, completed_at FROM chores WHERE completed = 1 AND frequency != 'once'"
    )

    for row in rows:
        if not row["completed_at"]:
            continue
        try:
            comp_date = datetime.fromisoformat(row["completed_at"]).date()
        except ValueError:
            continue

        should_reset = False
        next_due = today.isoformat()

        if row["frequency"] == "daily" and comp_date < today:
            should_reset = True
        elif row["frequency"] == "weekly" and (today - comp_date).days >= 7:
            should_reset = True
        elif row["frequency"] == "monthly" and (today - comp_date).days >= 30:
            should_reset = True

        if should_reset:
            db.execute(
                """
                UPDATE chores
                SET completed = 0, completed_by = NULL, completed_at = NULL, due_date = ?
                WHERE id = ?
                """,
                (next_due, row["id"]),
            )


class ChoreHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def log_message(self, format, *args):
        pass

    def send_json(self, payload, status=HTTPStatus.OK):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/state":
            with get_conn() as db:
                refresh_recurring_chores(db)
                members = db.fetchall("SELECT * FROM members ORDER BY points DESC, id ASC")
                chores = db.fetchall(
                    """
                    SELECT c.*,
                           m.name AS assigned_name, m.avatar AS assigned_avatar, m.color AS assigned_color,
                           cm.name AS completed_by_name, cm.avatar AS completed_by_avatar
                    FROM chores c
                    LEFT JOIN members m ON c.assigned_to = m.id
                    LEFT JOIN members cm ON c.completed_by = cm.id
                    ORDER BY c.completed ASC,
                             CASE WHEN c.due_date IS NULL THEN 1 ELSE 0 END,
                             c.due_date ASC,
                             c.id DESC
                    """
                )
                history = db.fetchall("SELECT * FROM history ORDER BY id DESC LIMIT 30")
            self.send_json({"members": members, "chores": chores, "history": history})
            return

        if path == "/":
            self.path = "/index.html"
        return super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        try:
            data = self.read_json()
        except Exception:
            self.send_json({"error": "JSON invalide"}, HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/members":
            name = (data.get("name") or "").strip()
            if not name:
                self.send_json({"error": "Le prénom est requis"}, HTTPStatus.BAD_REQUEST)
                return
            avatar = (data.get("avatar") or "🧑").strip()
            color = (data.get("color") or "#2F6F5E").strip()
            now = datetime.now().isoformat(timespec="seconds")
            with get_conn() as db:
                new_id = db.insert_returning_id(
                    "INSERT INTO members (name, avatar, color, points, created_at) VALUES (?, ?, ?, 0, ?)",
                    (name, avatar, color, now),
                )
                row = db.fetchone("SELECT * FROM members WHERE id = ?", (new_id,))
            self.send_json(row, HTTPStatus.CREATED)
            return

        if path == "/api/chores":
            title = (data.get("title") or "").strip()
            if not title:
                self.send_json({"error": "Le titre de la tâche est requis"}, HTTPStatus.BAD_REQUEST)
                return
            room = (data.get("room") or "Général").strip()
            frequency = data.get("frequency") or "once"
            if frequency not in ("once", "daily", "weekly", "monthly"):
                frequency = "once"
            points = max(1, min(500, int(data.get("points") or 10)))
            assigned_to = data.get("assigned_to") or None
            due_date = data.get("due_date") or date.today().isoformat()
            now = datetime.now().isoformat(timespec="seconds")

            with get_conn() as db:
                new_id = db.insert_returning_id(
                    """
                    INSERT INTO chores (title, room, frequency, points, assigned_to, due_date, completed, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                    """,
                    (title, room, frequency, points, assigned_to, due_date, now),
                )
                row = db.fetchone("SELECT * FROM chores WHERE id = ?", (new_id,))
            self.send_json(row, HTTPStatus.CREATED)
            return

        if path == "/api/points/reset":
            with get_conn() as db:
                db.execute("UPDATE members SET points = 0")
            self.send_json({"ok": True})
            return

        self.send_json({"error": "Route introuvable"}, HTTPStatus.NOT_FOUND)

    def do_PATCH(self):
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]

        try:
            data = self.read_json()
        except Exception:
            self.send_json({"error": "JSON invalide"}, HTTPStatus.BAD_REQUEST)
            return

        # /api/chores/<id>/toggle
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "chores" and parts[3] == "toggle":
            chore_id = int(parts[2])
            member_id = data.get("member_id")
            now = datetime.now().isoformat(timespec="seconds")

            with get_conn() as db:
                chore = db.fetchone("SELECT * FROM chores WHERE id = ?", (chore_id,))
                if not chore:
                    self.send_json({"error": "Tâche introuvable"}, HTTPStatus.NOT_FOUND)
                    return

                if chore["completed"] == 0:
                    who_id = member_id or chore["assigned_to"]
                    member_name = "Famille"
                    if who_id:
                        m = db.fetchone("SELECT id, name FROM members WHERE id = ?", (who_id,))
                        if m:
                            member_name = m["name"]
                            db.execute(
                                "UPDATE members SET points = points + ? WHERE id = ?",
                                (chore["points"], who_id),
                            )
                        else:
                            who_id = None

                    db.execute(
                        "UPDATE chores SET completed = 1, completed_by = ?, completed_at = ? WHERE id = ?",
                        (who_id, now, chore_id),
                    )
                    db.execute(
                        """
                        INSERT INTO history (chore_id, chore_title, room, member_id, member_name, points, completed_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (chore_id, chore["title"], chore["room"], who_id, member_name, chore["points"], now),
                    )
                else:
                    prev_who = chore["completed_by"]
                    if prev_who:
                        clamp_fn = "GREATEST" if db.is_pg else "MAX"
                        db.execute(
                            f"UPDATE members SET points = {clamp_fn}(0, points - ?) WHERE id = ?",
                            (chore["points"], prev_who),
                        )
                    db.execute(
                        "UPDATE chores SET completed = 0, completed_by = NULL, completed_at = NULL WHERE id = ?",
                        (chore_id,),
                    )
                    last_hist = db.fetchone(
                        "SELECT id FROM history WHERE chore_id = ? ORDER BY id DESC LIMIT 1",
                        (chore_id,),
                    )
                    if last_hist:
                        db.execute("DELETE FROM history WHERE id = ?", (last_hist["id"],))

            self.send_json({"ok": True})
            return

        # /api/chores/<id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "chores":
            chore_id = int(parts[2])
            with get_conn() as db:
                chore = db.fetchone("SELECT * FROM chores WHERE id = ?", (chore_id,))
                if not chore:
                    self.send_json({"error": "Tâche introuvable"}, HTTPStatus.NOT_FOUND)
                    return

                title = (data.get("title") if "title" in data else chore["title"]).strip()
                room = (data.get("room") if "room" in data else chore["room"]).strip()
                frequency = data.get("frequency") if "frequency" in data else chore["frequency"]
                points = max(1, min(500, int(data["points"]))) if "points" in data else chore["points"]
                assigned_to = data["assigned_to"] if "assigned_to" in data else chore["assigned_to"]
                due_date = data["due_date"] if "due_date" in data else chore["due_date"]

                db.execute(
                    """
                    UPDATE chores
                    SET title = ?, room = ?, frequency = ?, points = ?, assigned_to = ?, due_date = ?
                    WHERE id = ?
                    """,
                    (title, room, frequency, points, assigned_to, due_date, chore_id),
                )
            self.send_json({"ok": True})
            return

        # /api/members/<id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "members":
            member_id = int(parts[2])
            with get_conn() as db:
                member = db.fetchone("SELECT * FROM members WHERE id = ?", (member_id,))
                if not member:
                    self.send_json({"error": "Membre introuvable"}, HTTPStatus.NOT_FOUND)
                    return
                name = (data.get("name") if "name" in data else member["name"]).strip()
                avatar = (data.get("avatar") if "avatar" in data else member["avatar"]).strip()
                color = (data.get("color") if "color" in data else member["color"]).strip()
                db.execute(
                    "UPDATE members SET name = ?, avatar = ?, color = ? WHERE id = ?",
                    (name, avatar, color, member_id),
                )
            self.send_json({"ok": True})
            return

        self.send_json({"error": "Route introuvable"}, HTTPStatus.NOT_FOUND)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "chores":
            chore_id = int(parts[2])
            with get_conn() as db:
                db.execute("DELETE FROM chores WHERE id = ?", (chore_id,))
            self.send_json({"ok": True})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "members":
            member_id = int(parts[2])
            with get_conn() as db:
                db.execute("DELETE FROM members WHERE id = ?", (member_id,))
            self.send_json({"ok": True})
            return

        self.send_json({"error": "Route introuvable"}, HTTPStatus.NOT_FOUND)


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def main():
    init_db()
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), ChoreHandler)
    mode = "PostgreSQL (cloud)" if DATABASE_URL else "SQLite (local)"
    local_ip = get_local_ip()
    print(f"🏠 La Maison (Ménage en Famille) est en ligne ! [{mode}]")
    print(f"   • Sur cet ordinateur : http://localhost:{port}")
    print(f"   • Sur le Wi-Fi familial : http://{local_ip}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt du serveur.")
        server.server_close()


if __name__ == "__main__":
    main()
