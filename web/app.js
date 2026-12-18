import { connection } from "./model.js";
const login = document.querySelector("#login"),
  field = document.querySelector("#token"),
  workspace = document.querySelector("#workspace"),
  toast = document.querySelector("#toast");
let client, notice;
function flash(text) {
  clearTimeout(notice);
  toast.textContent = text;
  toast.hidden = false;
  notice = setTimeout(() => (toast.hidden = true), 5000);
}
function logout() {
  sessionStorage.removeItem("aeolus.token");
  client?.close();
  workspace.replaceChildren();
  workspace.hidden = true;
  login.hidden = false;
  field.focus();
}
function start(token) {
  client?.close();
  client = connection(
    token,
    (state) => {
      sessionStorage.setItem("aeolus.token", token);
      login.hidden = true;
      workspace.hidden = false;
      workspace.textContent = "Aeolus · " + state.subjects.length + " projects";
    },
    () => flash("Offline"),
    () => {
      logout();
      flash("Invalid access token");
    },
  );
}
login.onsubmit = (e) => {
  e.preventDefault();
  start(field.value.trim());
  field.value = "";
};
if (sessionStorage.getItem("aeolus.token"))
  start(sessionStorage.getItem("aeolus.token"));
