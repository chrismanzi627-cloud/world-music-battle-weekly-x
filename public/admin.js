
const API = "/api";

async function request(url, options = {}) {
  const { headers = {}, ...restOptions } = options;
  const response = await fetch(API + url, {
    credentials: "same-origin",
    ...restOptions,
    headers: {
      "Content-Type": "application/json",
      ...headers
    }
  });
  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch (error) {
    throw new Error(
      `Server returned HTML or invalid JSON. URL: ${API + url}. Status: ${response.status}`
    );
  }
  if (!response.ok) {
    throw new Error(data.error || `Request failed: ${response.status}`);
  }
  return data;
}

function showMessage(id, message, error = false) {
  const el = document.getElementById(id);
  if (el) {
    el.textContent = message;
    el.style.color = error ? "#dc2626" : "#15803d";
  }
}

async function checkAdmin() {
  const data = await request("/me");

  if (!data.user || data.user.role !== "admin") {
    window.location.href = "/";
    return false;
  }

  return true;
}

async function loadStats() {
  const data = await request("/admin/stats");

  document.getElementById("usersCount").textContent = data.users;
  document.getElementById("artistsCount").textContent = data.artists;
  document.getElementById("songsCount").textContent = data.songs;
  document.getElementById("competitionsCount").textContent = data.competitions;
  document.getElementById("votesCount").textContent = data.votes;
  document.getElementById("activeCount").textContent = data.activeCompetitions;
}

async function loadArtists() {
  const data = await request("/admin/artists");

  const table = document.getElementById("artistsTable");
  const select = document.getElementById("artistSelect");

  table.replaceChildren();
  select.replaceChildren();

  data.artists.forEach(artist => {
    const tr = document.createElement("tr");

    const name = document.createElement("td");
    name.textContent = artist.name;

    const country = document.createElement("td");
    country.textContent = artist.country || "-";

    const action = document.createElement("td");
    const edit = document.createElement("button");
    edit.className = "action";
    edit.textContent = "Edit";

    edit.addEventListener("click", async () => {
      const newName = prompt("Artist name:", artist.name);
      if (newName === null) return;

      const newCountry = prompt("Country:", artist.country || "");
      if (newCountry === null) return;

      const newPhoto = prompt("Photo URL:", artist.photo_url || "");
      if (newPhoto === null) return;

      try {
        await request(`/admin/artists/${artist.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: newName,
            country: newCountry,
            photoUrl: newPhoto
          })
        });

        await refreshAll();
        showMessage("artistMessage", "Artist updated successfully.");
      } catch (error) {
        showMessage("artistMessage", error.message, true);
      }
    });

    action.appendChild(edit);
    const deleteArtist = document.createElement("button");
    deleteArtist.className = "action";
    deleteArtist.textContent = "Delete";
    deleteArtist.style.marginLeft = "8px";
    deleteArtist.addEventListener("click", async () => {
      if (!confirm(`Delete artist "${artist.name}"? This is only allowed when no songs are linked.`)) return;
      try {
        await request(`/admin/artists/${artist.id}`, {
          method: "DELETE"
        });
        await refreshAll();
        showMessage("artistMessage", "Artist deleted successfully.");
      } catch (error) {
        showMessage("artistMessage", error.message, true);
      }
    });
    action.appendChild(deleteArtist);
    tr.append(name, country, action);
    table.appendChild(tr);

    const option = document.createElement("option");
    option.value = artist.id;
    option.textContent = artist.name;
    select.appendChild(option);
  });
}

async function loadSongs() {
  const data = await request("/admin/songs");

  const table = document.getElementById("songsTable");
  const checkboxes = document.getElementById("songCheckboxes");

  table.replaceChildren();
  checkboxes.replaceChildren();

  data.songs.forEach(song => {
    const tr = document.createElement("tr");

    const title = document.createElement("td");
    title.textContent = song.title;

    const artist = document.createElement("td");
    artist.textContent = `${song.artist} (ID: ${song.artistId})`;

    const status = document.createElement("td");

    const button = document.createElement("button");
    button.className = "action";
    button.textContent = song.is_active ? "Deactivate" : "Activate";

    button.addEventListener("click", async () => {
      try {
        await request(`/admin/songs/${song.id}/status`, {
          method: "PATCH",
          body: JSON.stringify({ active: !Boolean(song.is_active) })
        });

        await refreshAll();
      } catch (error) {
        showMessage("songMessage", error.message, true);
      }
    });

    status.appendChild(button);
    const deleteSong = document.createElement("button");
    deleteSong.className = "action";
    deleteSong.textContent = "Delete";
    deleteSong.style.marginLeft = "8px";
    deleteSong.addEventListener("click", async () => {
      if (!confirm(`Delete song "${song.title}"? Songs with voting or competition history cannot be deleted.`)) return;
      try {
        await request(`/admin/songs/${song.id}`, {
          method: "DELETE"
        });
        await refreshAll();
        showMessage("songMessage", "Song deleted successfully.");
      } catch (error) {
        showMessage("songMessage", error.message, true);
      }
    });
    status.appendChild(deleteSong);
    tr.append(title, artist, status);
    table.appendChild(tr);

    if (song.is_active) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");

      checkbox.type = "checkbox";
      checkbox.value = song.id;
      checkbox.style.width = "auto";

      label.append(checkbox, document.createTextNode(" " + song.title + " â€” " + song.artist));
      checkboxes.appendChild(label);
    }
  });
}

async function loadResults() {
  const data = await request("/results");
  const container = document.getElementById("resultsList");

  container.replaceChildren();

  if (!data.results.length) {
    container.textContent = "No competition results yet.";
    return;
  }

  data.results.forEach(result => {
    const item = document.createElement("div");
    item.className = "stat";

    const title = document.createElement("h3");
    title.textContent = result.title;

    const winner = document.createElement("p");
    winner.textContent = result.winner_title
      ? `Winner: ${result.winner_title} â€” ${result.winner_artist}`
      : "Tie or no votes";

    const votes = document.createElement("p");
    votes.textContent = `Total votes: ${result.total_votes}`;

    item.append(title, winner, votes);
    container.appendChild(item);
  });
}

async function loadCompetition() {
  const data = await request("/admin/competition/current");
  const container = document.getElementById("adminCompetition");

  container.replaceChildren();

  if (!data.competition) {
    container.textContent = "No active competition.";
    return;
  }

  const heading = document.createElement("h3");
  heading.textContent = data.competition.title;

  const list = document.createElement("ul");

  data.competition.songs.forEach(song => {
    const li = document.createElement("li");
    li.textContent = `${song.title} â€” ${song.artist}: ${song.votes} votes`;
    list.appendChild(li);
  });

  const close = document.createElement("button");
  close.className = "action";
  close.textContent = "Close Competition";

  close.addEventListener("click", async () => {
    if (!confirm("Close this competition?")) return;

    try {
      await request(`/admin/competitions/${data.competition.id}/close`, {
        method: "POST"
      });

      await refreshAll();
      showMessage("competitionMessage", "Competition closed.");
    } catch (error) {
      showMessage("competitionMessage", error.message, true);
    }
  });

  container.append(heading, list, close);
}

async function loadUsers() {
  const data = await request("/admin/users");
  const table = document.getElementById("usersTable");
  const message = document.getElementById("usersMessage");
  table.replaceChildren();
  if (!data.users.length) {
    message.textContent = "No registered users found.";
    return;
  }
  data.users.forEach(user => {
    const tr = document.createElement("tr");
    [user.id, user.name, user.email, user.role,
      user.created_at ? new Date(user.created_at).toLocaleString() : "-"
    ].forEach(value => {
      const td = document.createElement("td");
      td.textContent = value == null ? "-" : String(value);
      tr.appendChild(td);
    });
    table.appendChild(tr);
  });
  message.textContent = "Showing up to 200 registered users.";
}
async function loadVotingHistory() {
  const data = await request("/admin/voting-history");
  const table = document.getElementById("votingHistoryTable");
  const message = document.getElementById("votingMessage");
  table.replaceChildren();
  if (!data.history.length) {
    message.textContent = "No voting history found.";
    return;
  }
  data.history.forEach(vote => {
    const tr = document.createElement("tr");
    [
      vote.user_name,
      vote.user_email,
      vote.song_title,
      vote.artist_name,
      vote.competition_title,
      vote.created_at ? new Date(vote.created_at).toLocaleString() : "-"
    ].forEach(value => {
      const td = document.createElement("td");
      td.textContent = value == null ? "-" : String(value);
      tr.appendChild(td);
    });
    table.appendChild(tr);
  });
  message.textContent = "Showing the latest 100 votes.";
}async function refreshAll() {
  await Promise.all([
    loadStats(),
    loadArtists(),
    loadSongs(),
    loadResults(),
    loadCompetition(),
    loadUsers(),
    loadVotingHistory()
  ]);
}

document.getElementById("artistForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));

  try {
    await request("/admin/artists", {
      method: "POST",
      body: JSON.stringify(values)
    });

    form.reset();
    await refreshAll();
    showMessage("artistMessage", "Artist added successfully!");
  } catch (error) {
    showMessage("artistMessage", error.message, true);
  }
});

document.getElementById("songForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));

  try {
    await request("/admin/songs", {
      method: "POST",
      body: JSON.stringify({
        ...values,
        artistId: Number(values.artistId)
      })
    });

    form.reset();
    await refreshAll();
    showMessage("songMessage", "Song added successfully!");
  } catch (error) {
    showMessage("songMessage", error.message, true);
  }
});

document.getElementById("competitionForm").addEventListener("submit", async event => {
  event.preventDefault();

  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));

  const songIds = [...document.querySelectorAll(
    "#songCheckboxes input:checked"
  )].map(input => Number(input.value));

  try {
    await request("/admin/competitions", {
      method: "POST",
      body: JSON.stringify({
        ...values,
        songIds
      })
    });

    form.reset();
    await refreshAll();
    showMessage("competitionMessage", "Competition created successfully!");
  } catch (error) {
    showMessage("competitionMessage", error.message, true);
  }
});

document.getElementById("logoutBtn").addEventListener("click", async () => {
  try {
    await request("/logout", { method: "POST" });
    window.location.href = "/";
  } catch (error) {
    alert(error.message);
  }
});

(async function startDashboard() {
  try {
    const allowed = await checkAdmin();
    if (allowed) await refreshAll();
  } catch (error) {
    alert("Dashboard error: " + error.message);
  }
})();


