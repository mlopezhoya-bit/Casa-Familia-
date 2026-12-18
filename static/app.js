const state = {
  members: [],
  chores: [],
  history: [],
  activeMemberId: localStorage.getItem("activeMemberId")
    ? Number(localStorage.getItem("activeMemberId"))
    : null,
  roomFilter: "all",
  onlyMine: false,
  hideDone: false,
  activeTab: "tasks",
};

const FREQ_LABELS = {
  once: "Une fois",
  daily: "Tous les jours",
  weekly: "Chaque semaine",
  monthly: "Chaque mois",
};

const ROOM_ICONS = {
  "Cuisine": "🍳",
  "Salon": "🛋️",
  "Salle de bain": "🚿",
  "Chambres": "🛏️",
  "Extérieur": "🌿",
  "Général": "🏠",
};

// --- Utilitaires ---
function todayISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 10);
}

function formatDateFr(iso) {
  if (!iso) return "";
  const today = todayISO();
  if (iso === today) return "Aujourd'hui";
  const d = new Date(iso + "T00:00:00");
  const t = new Date(today + "T00:00:00");
  const diff = Math.round((d - t) / 86400000);
  if (diff === 1) return "Demain";
  if (diff === -1) return "Hier";
  return d.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Erreur serveur");
  }
  return res.json();
}

// --- Chargement des données ---
async function loadState() {
  const data = await api("/api/state");
  state.members = data.members;
  state.chores = data.chores;
  state.history = data.history;

  if (
    state.activeMemberId &&
    !state.members.some((m) => m.id === state.activeMemberId)
  ) {
    state.activeMemberId = null;
    localStorage.removeItem("activeMemberId");
  }

  renderAll();
}

// --- Rendu ---
function renderAll() {
  renderHeaderProgress();
  renderWhoBar();
  renderChores();
  renderSchedule();
  renderFamily();
  populateMemberSelect();
}

function renderHeaderProgress() {
  const todayLabel = document.getElementById("today-label");
  todayLabel.textContent = new Date().toLocaleDateString("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  const total = state.chores.length;
  const done = state.chores.filter((c) => c.completed).length;
  const pct = total ? Math.round((done / total) * 100) : 0;

  document.getElementById("progress-text").textContent = `${done} / ${total} faites`;
  document.getElementById("progress-bar-fill").style.width = `${pct}%`;
}

function renderWhoBar() {
  const container = document.getElementById("who-pills");
  container.innerHTML = "";

  const allBtn = document.createElement("button");
  allBtn.className = `who-pill ${state.activeMemberId === null ? "active" : ""}`;
  if (state.activeMemberId === null) allBtn.style.background = "#1f2421";
  allBtn.textContent = "👨‍👩‍👧‍👦 Tout le monde";
  allBtn.onclick = () => {
    state.activeMemberId = null;
    localStorage.removeItem("activeMemberId");
    renderAll();
  };
  container.appendChild(allBtn);

  state.members.forEach((m) => {
    const btn = document.createElement("button");
    const isActive = state.activeMemberId === m.id;
    btn.className = `who-pill ${isActive ? "active" : ""}`;
    if (isActive) btn.style.background = m.color;
    btn.textContent = `${m.avatar} ${m.name}`;
    btn.onclick = () => {
      state.activeMemberId = m.id;
      localStorage.setItem("activeMemberId", String(m.id));
      renderAll();
    };
    container.appendChild(btn);
  });
}

function renderChores() {
  const list = document.getElementById("chore-list");
  list.innerHTML = "";
  const today = todayISO();

  const filtered = state.chores.filter((c) => {
    if (state.roomFilter !== "all" && c.room !== state.roomFilter) return false;
    if (state.hideDone && c.completed) return false;
    if (state.onlyMine && state.activeMemberId !== null && c.assigned_to !== state.activeMemberId) {
      return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Aucune tâche à afficher pour ces filtres. Bravo ou ajoutez-en une nouvelle !";
    list.appendChild(empty);
    return;
  }

  filtered.forEach((c) => {
    const card = document.createElement("div");
    card.className = `chore-card ${c.completed ? "done" : ""}`;

    const checkBtn = document.createElement("button");
    checkBtn.className = "chore-check";
    checkBtn.title = c.completed ? "Marquer à faire" : "Marquer comme faite";
    checkBtn.textContent = c.completed ? "✓" : "";
    checkBtn.onclick = () => toggleChore(c);

    const main = document.createElement("div");
    main.className = "chore-main";

    const title = document.createElement("div");
    title.className = "chore-title";
    title.textContent = c.title;

    const meta = document.createElement("div");
    meta.className = "chore-meta";

    const roomBadge = document.createElement("span");
    roomBadge.className = "badge";
    roomBadge.textContent = `${ROOM_ICONS[c.room] || "🏠"} ${c.room}`;
    meta.appendChild(roomBadge);

    if (c.frequency !== "once") {
      const freqBadge = document.createElement("span");
      freqBadge.className = "badge";
      freqBadge.textContent = `🔁 ${FREQ_LABELS[c.frequency] || c.frequency}`;
      meta.appendChild(freqBadge);
    }

    if (c.due_date) {
      const dueBadge = document.createElement("span");
      const isLate = !c.completed && c.due_date < today;
      dueBadge.className = `badge ${isLate ? "badge-late" : ""}`;
      dueBadge.textContent = `${isLate ? "⚠️ " : "📅 "}${formatDateFr(c.due_date)}`;
      meta.appendChild(dueBadge);
    }

    if (c.assigned_name) {
      const memBadge = document.createElement("span");
      memBadge.className = "badge badge-member";
      memBadge.style.background = c.assigned_color || "#2f6f5e";
      memBadge.textContent = `${c.assigned_avatar} ${c.assigned_name}`;
      meta.appendChild(memBadge);
    } else {
      const freeBadge = document.createElement("span");
      freeBadge.className = "badge";
      freeBadge.textContent = "🤝 Libre";
      meta.appendChild(freeBadge);
    }

    const ptsBadge = document.createElement("span");
    ptsBadge.className = "badge badge-points";
    ptsBadge.textContent = `⭐ ${c.points} pts`;
    meta.appendChild(ptsBadge);

    if (c.completed && c.completed_by_name) {
      const doneBy = document.createElement("span");
      doneBy.textContent = `Fait par ${c.completed_by_avatar || ""} ${c.completed_by_name}`;
      meta.appendChild(doneBy);
    }

    main.appendChild(title);
    main.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "chore-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "icon-btn";
    editBtn.title = "Modifier";
    editBtn.textContent = "✏️";
    editBtn.onclick = () => openChoreModal(c);

    const delBtn = document.createElement("button");
    delBtn.className = "icon-btn";
    delBtn.title = "Supprimer";
    delBtn.textContent = "🗑️";
    delBtn.onclick = () => deleteChore(c);

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    card.appendChild(checkBtn);
    card.appendChild(main);
    card.appendChild(actions);
    list.appendChild(card);
  });
}

function renderSchedule() {
  const grid = document.getElementById("schedule-grid");
  grid.innerHTML = "";
  const today = todayISO();

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(today + "T00:00:00");
    d.setDate(d.getDate() + i);
    const iso = d.toISOString().slice(0, 10);
    days.push({
      iso,
      label: i === 0 ? "Aujourd'hui" : i === 1 ? "Demain" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "short" }),
    });
  }

  // Tâches en retard
  const late = state.chores.filter((c) => !c.completed && c.due_date && c.due_date < today);
  if (late.length > 0) {
    const col = document.createElement("div");
    col.className = "day-col";
    const h3 = document.createElement("h3");
    h3.innerHTML = `<span>⚠️ En retard</span><span class="badge badge-late">${late.length}</span>`;
    col.appendChild(h3);
    late.forEach((c) => col.appendChild(makeScheduleItem(c)));
    grid.appendChild(col);
  }

  days.forEach((day) => {
    const items = state.chores.filter((c) => c.due_date === day.iso);
    const col = document.createElement("div");
    col.className = "day-col";
    const h3 = document.createElement("h3");
    const titleSpan = document.createElement("span");
    titleSpan.textContent = day.label;
    const countSpan = document.createElement("span");
    countSpan.className = "badge";
    countSpan.textContent = String(items.length);
    h3.appendChild(titleSpan);
    h3.appendChild(countSpan);
    col.appendChild(h3);

    if (items.length === 0) {
      const p = document.createElement("p");
      p.style.color = "var(--text-muted)";
      p.style.fontSize = "0.84rem";
      p.textContent = "Rien de prévu";
      col.appendChild(p);
    } else {
      items.forEach((c) => col.appendChild(makeScheduleItem(c)));
    }
    grid.appendChild(col);
  });
}

function makeScheduleItem(c) {
  const el = document.createElement("div");
  el.className = `day-item ${c.completed ? "done" : ""}`;
  el.style.cursor = "pointer";
  el.onclick = () => toggleChore(c);

  const left = document.createElement("span");
  left.textContent = `${c.completed ? "✅ " : "⬜ "}${c.title}`;

  const right = document.createElement("span");
  right.textContent = c.assigned_avatar || "🤝";
  right.title = c.assigned_name || "Libre";

  el.appendChild(left);
  el.appendChild(right);
  return el;
}

function renderFamily() {
  const grid = document.getElementById("members-grid");
  grid.innerHTML = "";

  state.members.forEach((m, index) => {
    const row = document.createElement("div");
    row.className = "member-row";

    const av = document.createElement("div");
    av.className = "member-avatar";
    av.style.background = m.color;
    av.textContent = m.avatar;

    const info = document.createElement("div");
    info.className = "member-info";

    const name = document.createElement("div");
    name.className = "member-name";
    const medal = index === 0 && m.points > 0 ? "🥇 " : index === 1 && m.points > 0 ? "🥈 " : index === 2 && m.points > 0 ? "🥉 " : "";
    name.textContent = `${medal}${m.name}`;

    const pts = document.createElement("div");
    pts.className = "member-pts";
    pts.textContent = `⭐ ${m.points} points`;

    info.appendChild(name);
    info.appendChild(pts);

    const actions = document.createElement("div");
    actions.className = "chore-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "icon-btn";
    editBtn.title = "Modifier";
    editBtn.textContent = "✏️";
    editBtn.onclick = () => openMemberModal(m);

    const delBtn = document.createElement("button");
    delBtn.className = "icon-btn";
    delBtn.title = "Supprimer";
    delBtn.textContent = "🗑️";
    delBtn.onclick = () => deleteMember(m);

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    row.appendChild(av);
    row.appendChild(info);
    row.appendChild(actions);
    grid.appendChild(row);
  });

  const histEl = document.getElementById("history-list");
  histEl.innerHTML = "";
  if (state.history.length === 0) {
    const p = document.createElement("p");
    p.style.color = "var(--text-muted)";
    p.textContent = "Aucune tâche terminée récemment.";
    histEl.appendChild(p);
    return;
  }

  state.history.forEach((h) => {
    const item = document.createElement("div");
    item.className = "history-item";
    const left = document.createElement("span");
    left.textContent = `✅ ${h.member_name} a fait "${h.chore_title}"`;
    const right = document.createElement("span");
    right.className = "badge badge-points";
    right.textContent = `+${h.points} pts`;
    item.appendChild(left);
    item.appendChild(right);
    histEl.appendChild(item);
  });
}

function populateMemberSelect() {
  const sel = document.getElementById("chore-assigned");
  const current = sel.value;
  sel.innerHTML = '<option value="">À tour de rôle / Libre</option>';
  state.members.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = String(m.id);
    opt.textContent = `${m.avatar} ${m.name}`;
    sel.appendChild(opt);
  });
  sel.value = current;
}

// --- Actions API ---
async function toggleChore(chore) {
  await api(`/api/chores/${chore.id}/toggle`, {
    method: "PATCH",
    body: JSON.stringify({ member_id: state.activeMemberId }),
  });
  if (!chore.completed) {
    showToast(`Bravo ! +${chore.points} points 🎉`);
  }
  await loadState();
}

async function deleteChore(chore) {
  if (!confirm(`Supprimer la tâche « ${chore.title} » ?`)) return;
  await api(`/api/chores/${chore.id}`, { method: "DELETE" });
  showToast("Tâche supprimée");
  await loadState();
}

async function deleteMember(member) {
  if (!confirm(`Supprimer ${member.name} de la famille ?`)) return;
  await api(`/api/members/${member.id}`, { method: "DELETE" });
  showToast(`${member.name} retiré(e)`);
  await loadState();
}

// --- Modals ---
function openChoreModal(chore = null) {
  const modal = document.getElementById("chore-modal");
  document.getElementById("chore-modal-title").textContent = chore ? "Modifier la tâche" : "Nouvelle tâche";
  document.getElementById("chore-id").value = chore ? chore.id : "";
  document.getElementById("chore-title").value = chore ? chore.title : "";
  document.getElementById("chore-room").value = chore ? chore.room : "Général";
  document.getElementById("chore-frequency").value = chore ? chore.frequency : "once";
  document.getElementById("chore-assigned").value = chore && chore.assigned_to ? String(chore.assigned_to) : "";
  document.getElementById("chore-due").value = chore && chore.due_date ? chore.due_date : todayISO();
  document.getElementById("chore-points").value = chore ? chore.points : 15;
  modal.hidden = false;
  document.getElementById("chore-title").focus();
}

function closeChoreModal() {
  document.getElementById("chore-modal").hidden = true;
}

function openMemberModal(member = null) {
  const modal = document.getElementById("member-modal");
  document.getElementById("member-modal-title").textContent = member ? "Modifier le membre" : "Nouveau membre";
  document.getElementById("member-id").value = member ? member.id : "";
  document.getElementById("member-name").value = member ? member.name : "";

  const avatar = member ? member.avatar : "👩";
  const color = member ? member.color : "#D96B43";
  setPickerValue("emoji-picker", ".emoji-opt", "emoji", avatar, "member-avatar");
  setPickerValue("color-picker", ".color-opt", "color", color, "member-color");

  modal.hidden = false;
  document.getElementById("member-name").focus();
}

function closeMemberModal() {
  document.getElementById("member-modal").hidden = true;
}

function setPickerValue(containerId, selector, dataKey, value, inputId) {
  document.getElementById(inputId).value = value;
  document.querySelectorAll(`#${containerId} ${selector}`).forEach((btn) => {
    btn.classList.toggle("active", btn.dataset[dataKey] === value);
  });
}

// --- Événements ---
document.addEventListener("DOMContentLoaded", () => {
  // Onglets
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById(`tab-${tab.dataset.tab}`).classList.add("active");
    });
  });

  // Ajout rapide
  document.getElementById("quick-add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("quick-add-input");
    const room = document.getElementById("quick-add-room").value;
    const title = input.value.trim();
    if (!title) return;

    await api("/api/chores", {
      method: "POST",
      body: JSON.stringify({
        title,
        room,
        frequency: "once",
        points: 10,
        assigned_to: state.activeMemberId,
        due_date: todayISO(),
      }),
    });
    input.value = "";
    showToast("Tâche ajoutée !");
    await loadState();
  });

  // Filtres pièces
  document.querySelectorAll("#room-filters .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll("#room-filters .pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.roomFilter = pill.dataset.room;
      renderChores();
    });
  });

  document.getElementById("filter-only-mine").addEventListener("change", (e) => {
    state.onlyMine = e.target.checked;
    if (state.onlyMine && state.activeMemberId === null) {
      showToast("Sélectionnez d'abord votre prénom en haut !");
    }
    renderChores();
  });

  document.getElementById("filter-hide-done").addEventListener("change", (e) => {
    state.hideDone = e.target.checked;
    renderChores();
  });

  // Modal tâche
  document.getElementById("btn-open-new-chore").addEventListener("click", () => openChoreModal());
  document.getElementById("btn-close-chore-modal").addEventListener("click", closeChoreModal);
  document.getElementById("btn-cancel-chore").addEventListener("click", closeChoreModal);

  document.getElementById("chore-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("chore-id").value;
    const payload = {
      title: document.getElementById("chore-title").value.trim(),
      room: document.getElementById("chore-room").value,
      frequency: document.getElementById("chore-frequency").value,
      assigned_to: document.getElementById("chore-assigned").value
        ? Number(document.getElementById("chore-assigned").value)
        : null,
      due_date: document.getElementById("chore-due").value || null,
      points: Number(document.getElementById("chore-points").value) || 10,
    };

    if (id) {
      await api(`/api/chores/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
      showToast("Tâche mise à jour");
    } else {
      await api("/api/chores", { method: "POST", body: JSON.stringify(payload) });
      showToast("Nouvelle tâche créée !");
    }
    closeChoreModal();
    await loadState();
  });

  // Modal membre
  document.getElementById("btn-open-new-member").addEventListener("click", () => openMemberModal());
  document.getElementById("btn-close-member-modal").addEventListener("click", closeMemberModal);
  document.getElementById("btn-cancel-member").addEventListener("click", closeMemberModal);

  document.querySelectorAll(".emoji-opt").forEach((btn) => {
    btn.addEventListener("click", () => {
      setPickerValue("emoji-picker", ".emoji-opt", "emoji", btn.dataset.emoji, "member-avatar");
    });
  });

  document.querySelectorAll(".color-opt").forEach((btn) => {
    btn.addEventListener("click", () => {
      setPickerValue("color-picker", ".color-opt", "color", btn.dataset.color, "member-color");
    });
  });

  document.getElementById("member-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("member-id").value;
    const payload = {
      name: document.getElementById("member-name").value.trim(),
      avatar: document.getElementById("member-avatar").value,
      color: document.getElementById("member-color").value,
    };
    if (id) {
      await api(`/api/members/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
      showToast("Profil mis à jour");
    } else {
      await api("/api/members", { method: "POST", body: JSON.stringify(payload) });
      showToast("Bienvenue dans la famille !");
    }
    closeMemberModal();
    await loadState();
  });

  // Réinitialiser points
  document.getElementById("btn-reset-points").addEventListener("click", async () => {
    if (!confirm("Remettre les points de toute la famille à zéro ?")) return;
    await api("/api/points/reset", { method: "POST", body: "{}" });
    showToast("Compteur de points remis à zéro");
    await loadState();
  });

  loadState();
});
