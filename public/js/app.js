let currentUser=null,authMode="login",language="en",currentCompetition=null;
const $=id=>document.getElementById(id);
const fallbackPhoto="https://placehold.co/500x400/211d36/e9d5ff?text=Music";
async function api(url,options={}) {
  const response=await fetch(url,{credentials:"same-origin",headers:{"Content-Type":"application/json",...(options.headers||{})},...options});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error||"Request failed.");
  return data;
}
function esc(v=""){return String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function show(id){$(id).classList.remove("hidden");}
function hide(id){$(id).classList.add("hidden");}
function setLanguage(lang){
  language=lang;document.documentElement.lang=lang;$("langBtn").textContent=lang==="en"?"RW":"EN";
  document.querySelectorAll("[data-en]").forEach(el=>el.textContent=el.dataset[lang]);
}
function updateAccount(){ $("accountBtn").textContent=currentUser?(currentUser.role==="admin"?"ADMIN":"LOG OUT"):"LOGIN"; }
function formatDate(v){return new Date(v).toLocaleString(language==="rw"?"rw-RW":"en-GB",{dateStyle:"medium",timeStyle:"short"});}
async function loadMe(){const d=await api("/api/me");currentUser=d.user;updateAccount();}
function renderCompetition(c){
  const grid=$("songsGrid");currentCompetition=c;
  if(!c){
    $("competitionMeta").innerHTML="<strong>No active competition</strong><span>The next weekly competition will be announced soon.</span>";
    grid.innerHTML='<div class="empty-state"><strong>Stay tuned!</strong>There is no open competition right now.</div>';return;
  }
  $("competitionMeta").innerHTML=`<strong>${esc(c.title)}</strong><span>Closes: ${formatDate(c.endsAt)}</span><span>${c.songs.length} competing songs</span>`;
  if(c.hasVoted){
    $("statusPill").innerHTML="<i></i> VOTE RECEIVED";
  }else{$("statusPill").innerHTML="<i></i> VOTING OPEN";}
  grid.innerHTML=c.songs.map(s=>{
    const isMine=Number(c.myVote)===Number(s.id);
    const cover=s.coverUrl||s.photoUrl||fallbackPhoto;
    return `<article class="song-card">
      <img class="song-cover" src="${esc(cover)}" alt="${esc(s.title)} cover" onerror="this.src='${fallbackPhoto}'">
      <h3>${esc(s.title)}</h3><p class="artist">${esc(s.artist)}${s.country?" · "+esc(s.country):""}</p>
      <audio controls preload="none"><source src="${esc(s.audioUrl)}"></audio>
      <button class="vote-btn" data-song="${s.id}" ${c.hasVoted?"disabled":""}>${isMine?"YOUR VOTE":"VOTE FOR THIS SONG"}</button>
      <p class="vote-note">${isMine?"Your vote is recorded.":c.hasVoted?"Voting is limited to one song per week.":""}</p>
    </article>`;
  }).join("");
  grid.querySelectorAll("[data-song]").forEach(btn=>btn.addEventListener("click",()=>vote(Number(btn.dataset.song))));
}
async function loadCompetition(){
  try{const d=await api("/api/competition/current");renderCompetition(d.competition);}
  catch(e){$("songsGrid").innerHTML=`<p class="loading">${esc(e.message)}</p>`;}
}
async function vote(songId){
  if(!currentUser){setAuthMode("login");$("authMessage").textContent="Log in or create an account to vote.";show("authModal");return;}
  if(!currentCompetition)return;
  if(!confirm("Confirm your one vote for this week? You cannot change it afterwards."))return;
  try{const d=await api(`/api/competition/${currentCompetition.id}/vote`,{method:"POST",body:JSON.stringify({songId})});alert(d.message);await loadCompetition();}
  catch(e){alert(e.message);}
}
async function loadArtists(){
  try{const d=await api("/api/artists");$("artistsGrid").innerHTML=d.artists.length?d.artists.map(a=>`<article class="artist-card"><img src="${esc(a.photo_url||fallbackPhoto)}" alt="${esc(a.name)}" onerror="this.src='${fallbackPhoto}'"><h3>${esc(a.name)}</h3><p>${esc(a.country||"Worldwide")}</p></article>`).join(""):"<p class='loading'>Artists will be added by the admin.</p>";}
  catch(e){$("artistsGrid").textContent="Could not load artists.";}
}
async function loadResults(){
  try{const d=await api("/api/results");$("resultsList").innerHTML=d.results.length?d.results.map(r=>`<div class="result-row"><div><strong>${esc(r.title)}</strong><br><span>${r.winner_title?`${esc(r.winner_title)} — ${esc(r.winner_artist)}`:"Tie or no votes — winner not published"}</span></div><span>${Number(r.total_votes)} votes</span></div>`).join(""):"<p class='loading'>The first weekly winner will appear here after Sunday closing.</p>";}
  catch(e){$("resultsList").textContent="Could not load winners.";}
}
function setAuthMode(mode){
  authMode=mode;$("nameLabel").classList.toggle("hidden",mode==="login");$("authTitle").textContent=mode==="login"?"Welcome back":"Join the battle";$("authSubmit").textContent=mode==="login"?"Login":"Create account";$("loginTab").classList.toggle("active",mode==="login");$("registerTab").classList.toggle("active",mode==="register");$("authMessage").textContent="";
}
$("loginTab").onclick=()=>setAuthMode("login");$("registerTab").onclick=()=>setAuthMode("register");
$("closeModal").onclick=()=>hide("authModal");$("closeAdmin").onclick=()=>hide("adminModal");
$("langBtn").onclick=()=>setLanguage(language==="en"?"rw":"en");
$("accountBtn").onclick=async()=>{
  if(!currentUser){setAuthMode("login");show("authModal");return;}
  if(currentUser.role==="admin"){await openAdmin();return;}
  await api("/api/logout",{method:"POST"});currentUser=null;updateAccount();await loadCompetition();
};
$("authForm").onsubmit=async e=>{
  e.preventDefault();const payload={email:$("authEmail").value,password:$("authPassword").value};if(authMode==="register")payload.name=$("authName").value;
  try{const d=await api(`/api/${authMode}`,{method:"POST",body:JSON.stringify(payload)});currentUser=d.user;updateAccount();hide("authModal");e.target.reset();await loadCompetition();}
  catch(err){$("authMessage").textContent=err.message;}
};
async function refreshAdmin(){
  const [artists,songs,active]=await Promise.all([api("/api/admin/artists"),api("/api/admin/songs"),api("/api/admin/competition/current")]);
  $("artistSelect").innerHTML=artists.artists.map(a=>`<option value="${a.id}">${esc(a.name)}</option>`).join("");
  $("songCheckboxes").innerHTML=songs.songs.length?songs.songs.map(s=>`<label class="song-check"><input type="checkbox" name="songIds" value="${s.id}"><span>${esc(s.title)} — ${esc(s.artist)}</span></label>`).join(""):"Add songs before creating a competition.";
  const c=active.competition;
  $("adminCompetition").innerHTML=c?`<div class="admin-stats"><h3>Active: ${esc(c.title)}</h3><p class="small-note">Ends ${formatDate(c.ends_at)} · ${c.total_votes} total votes</p>${c.songs.map(s=>`<div class="stat-line"><span>${esc(s.title)} — ${esc(s.artist)}</span><strong>${s.votes} votes</strong></div>`).join("")}<button id="forceClose" class="close-battle">Close now and publish winner</button></div>`:"<p class='small-note'>No active weekly competition.</p>";
  const close=$("forceClose");if(close)close.onclick=async()=>{if(!confirm("Close this competition now? This cannot be undone."))return;try{const r=await api(`/api/admin/competitions/${c.id}/close`,{method:"POST"});$("adminMessage").textContent=r.message;await loadCompetition();await loadResults();await refreshAdmin();}catch(e){$("adminMessage").textContent=e.message;}};
}
async function openAdmin(){show("adminModal");try{await refreshAdmin();}catch(e){$("adminMessage").textContent=e.message;}}
$("artistForm").onsubmit=async e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));try{await api("/api/admin/artists",{method:"POST",body:JSON.stringify(d)});e.target.reset();$("adminMessage").textContent="Artist added.";await refreshAdmin();await loadArtists();}catch(err){$("adminMessage").textContent=err.message;}};
$("songForm").onsubmit=async e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));d.artistId=Number(d.artistId);try{await api("/api/admin/songs",{method:"POST",body:JSON.stringify(d)});e.target.reset();$("adminMessage").textContent="Song added.";await refreshAdmin();}catch(err){$("adminMessage").textContent=err.message;}};
$("competitionForm").onsubmit=async e=>{
  e.preventDefault();const fd=new FormData(e.target);const songIds=fd.getAll("songIds").map(Number);
  const localToIso=v=>new Date(v).toISOString();
  const payload={title:fd.get("title"),startsAt:localToIso(fd.get("startsAt")),endsAt:localToIso(fd.get("endsAt")),songIds};
  try{const d=await api("/api/admin/competitions",{method:"POST",body:JSON.stringify(payload)});$("adminMessage").textContent=d.message;e.target.reset();await refreshAdmin();await loadCompetition();}
  catch(err){$("adminMessage").textContent=err.message;}
};
$("year").textContent=new Date().getFullYear();
(async()=>{try{await loadMe();}catch(e){}updateAccount();await Promise.all([loadCompetition(),loadArtists(),loadResults()]);})();
