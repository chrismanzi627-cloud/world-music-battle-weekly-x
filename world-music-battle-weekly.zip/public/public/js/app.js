
const API = "/api";

async function request(path, options = {}) {
  const response = await fetch(API + path, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.message || "Something went wrong.");
  }

  return data;
}

const $ = (id) => document.getElementById(id);

let currentUser = null;
let currentCompetition = null;
let language = "en";

function showMessage(element, message, error = false) {
  if (!element) return;
  element.textContent = message;
  element.style.color = error ? "#dc2626" : "#16a34a";
}

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// LANGUAGE
$("langBtn")?.addEventListener("click", () => {
  language = language === "en" ? "rw" : "en";

  document.querySelectorAll("[data-en][data-rw]").forEach(element => {
    element.textContent = element.dataset[language];
  });

  $("langBtn").textContent = language === "en" ? "RW" : "EN";
});

// AUTH MODAL
function openAuth() {
  $("authModal")?.classList.add("show");
}

function closeAuth() {
  $("authModal")?.classList.remove("show");
}

$("accountBtn")?.addEventListener("click", () => {
  if (currentUser?.role === "admin") {
    window.location.href = "/admin.html";
  } else {
    openAuth();
  }
});

document.querySelectorAll("[data-auth-tab]").forEach(tab => {
  tab.addEventListener("click", () => {
    const mode = tab.dataset.authTab;
    const register = mode === "register";

    if ($("authName")) {
      $("authName").parentElement.hidden = !register;
    }

    if ($("authSubmit")) {
      $("authSubmit").textContent = register ? "Register" : "Login";
    }

    document.querySelectorAll("[data-auth-tab]").forEach(item => {
      item.classList.toggle("active", item === tab);
    });
  });
});

$("authForm")?.addEventListener("submit", async event => {
  event.preventDefault();

  const name = $("authName")?.value.trim();
  const email = $("authEmail")?.value.trim();
  const password = $("authPassword")?.value;
  const register = $("authName")?.parentElement.hidden === false;

  try {
    const result = await request(register ? "/register" : "/login", {
      method: "POST",
      body: JSON.stringify({ name, email, password })
    });

    currentUser = result.user;
    closeAuth();

    if (currentUser?.role === "admin") {
      window.location.href = "/admin.html";
      return;
    }

    updateAccountButton();
    await loadCompetition();

  } catch (error) {
    showMessage($("authMessage"), error.message, true);
  }
});

function updateAccountButton() {
  if ($("accountBtn")) {
    $("accountBtn").textContent = currentUser
      ? currentUser.role === "admin" ? "ADMIN" : "MY ACCOUNT"
      : "LOGIN";
  }
}

// USER
async function loadUser() {
  try {
    const data = await request("/me");
    currentUser = data.user;
    updateAccountButton();
  } catch (error) {
    console.error(error);
  }
}

// ARTISTS
async function loadArtists() {
  const container = $("artistsGrid");
  if (!container) return;

  try {
    const data = await request("/artists");
    container.replaceChildren();

    if (!data.artists?.length) {
      container.append(createElement("p", "", "No artists available yet."));
      return;
    }

    data.artists.forEach(artist => {
      const card = createElement("article", "artist-card");

      if (artist.photo_url) {
        const image = createElement("img", "artist-image");
        image.src = artist.photo_url;
        image.alt = artist.name || "Artist";
        card.append(image);
      }

      card.append(createElement("h3", "", artist.name));
      card.append(createElement("p", "", artist.country || ""));
      container.append(card);
    });
  } catch (error) {
    console.error("Artists:", error);
  }
}

// COMPETITION
async function loadCompetition() {
  const meta = $("competitionMeta");
  const grid = $("songsGrid");

  if (!meta || !grid) return;

  try {
    const data = await request("/competition/current");
    currentCompetition = data.competition;

    grid.replaceChildren();

    if (!currentCompetition) {
      meta.textContent = "No active competition right now.";
      if ($("statusPill")) $("statusPill").textContent = "CLOSED";
      grid.append(createElement("p", "", "A new competition will be announced soon."));
      return;
    }

    meta.textContent = currentCompetition.title || "This Week's Competition";

    if ($("statusPill")) {
      $("statusPill").textContent = currentCompetition.hasVoted
        ? "VOTE SUBMITTED"
        : "ACTIVE";
    }

    currentCompetition.songs?.forEach(song => {
      const card = createElement("article", "song-card");

      if (song.cover_url) {
        const image = createElement("img", "song-cover");
        image.src = song.cover_url;
        image.alt = song.title || "Song cover";
        card.append(image);
      }

      card.append(createElement("h3", "", song.title));
      card.append(createElement("p", "", song.artist || ""));

      if (song.audio_url) {
        const audio = createElement("audio", "song-audio");
        audio.controls = true;
        audio.src = song.audio_url;
        card.append(audio);
      }

      const voteButton = createElement(
        "button",
        "vote-button",
        currentCompetition.hasVoted ? "Already voted" : "Vote"
      );

      voteButton.disabled = Boolean(currentCompetition.hasVoted);

      voteButton.addEventListener("click", async () => {
        if (!currentUser) {
          openAuth();
          return;
        }

        try {
          await request(`/competition/${currentCompetition.id}/vote`, {
            method: "POST",
            body: JSON.stringify({ songId: song.id })
          });

          alert("Your vote has been submitted!");
          await loadCompetition();

        } catch (error) {
          alert(error.message);
        }
      });

      card.append(voteButton);
      grid.append(card);
    });

  } catch (error) {
    console.error("Competition:", error);
    meta.textContent = "Could not load competition.";
  }
}

// RESULTS
async function loadResults() {
  const container = $("resultsList");
  if (!container) return;

  try {
    const data = await request("/results");
    container.replaceChildren();

    if (!data.results?.length) {
      container.append(createElement("p", "", "No results available yet."));
      return;
    }

    data.results.forEach(result => {
      const item = createElement("div", "result-item");
      item.append(createElement("h3", "", result.title || result.song_title || "Competition result"));
      item.append(createElement("p", "", result.artist || ""));
      item.append(createElement("p", "", `Votes: ${result.votes ?? 0}`));
      container.append(item);
    });
  } catch (error) {
    console.error("Results:", error);
  }
}

// LOGOUT
async function logout() {
  try {
    await request("/logout", { method: "POST" });
    currentUser = null;
    updateAccountButton();
    await loadCompetition();
  } catch (error) {
    alert(error.message);
  }
}

// INITIALIZE
async function startApp() {
  if ($("year")) {
    $("year").textContent = new Date().getFullYear();
  }

  await loadUser();

  await Promise.all([
    loadArtists(),
    loadCompetition(),
    loadResults()
  ]);
}

startApp();
