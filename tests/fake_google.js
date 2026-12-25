// Stands in for Google Identity Services: the button signs in as window.__person at once.
window.google = { accounts: { id: (() => {
  let options = {};
  const jwt = () => { const p = window.__person; return "x." + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ sub: p.sub, given_name: p.name, exp: Math.floor(Date.now() / 1000) + 3600 })))) + ".x"; };
  return {
    initialize(o) { options = o; },
    renderButton(holder) { const b = document.createElement("button"); b.type = "button"; b.textContent = "Google"; b.onclick = () => options.callback({ credential: jwt() }); holder.replaceChildren(b); },
    prompt() {}, disableAutoSelect() {},
  };
})() } };
