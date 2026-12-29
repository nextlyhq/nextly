/**
 * The part of the forms plugin's page script that uploads a page form's
 * files as they are picked: each file goes to the form's own upload route
 * at once, with its progress shown and a way to remove it or try it again,
 * and the form then sends the uploaded files' ids instead of their bytes.
 *
 * Progressive: it readies only a file input whose description names where
 * its files go (`data-forms-upload`). Without the script, or where the site
 * cannot keep visitors' files private (no address is described then), the
 * input stays a plain file input and its file is posted with the form, as
 * it always was.
 *
 * What it draws under the input: a list of the picked files, each with its
 * name and size, a progress bar while it uploads, then "Uploaded" or the
 * reason it was not, and Remove (and Try again, for a failure that may pass)
 * as real buttons. A polite live region says each change. Its look follows
 * the page: inherited font and colour, `currentColor` for the bar.
 *
 * A send made while a file still uploads is held, the send button saying so,
 * and made once every upload ends; a send with a file that failed is held
 * until it is tried again or removed. A field a condition hides holds no
 * send (`condition-script`), and holds it again once it shows.
 *
 * @module form-provider/upload-script
 */

/**
 * The module's text. Plain browser JavaScript, written once: it reads only
 * the `data-forms-*` values the form's description put on the file input.
 */
export const UPLOAD_SCRIPT = `
// File inputs whose field a condition hides now, kept by the conditions'
// part of this module: their files hold no send, since a send leaves a
// hidden field's answer out and a visitor can't reach them to try again.
const uploadsOutOfSight = new WeakSet();
// What runs on a form just before a send its uploads held is made again,
// added to by the conditions' part: a field reading an upload's answer is
// judged on it first, so the browser asks for what the server will.
const uploadsBeforeSend = [];
const UPLOAD_STYLE_ID = "nextly-forms-files-style";
const UPLOAD_STYLE = [
  ".nx-forms-files{list-style:none;margin:.5em 0 0;padding:0;display:grid;gap:.375em}",
  ".nx-forms-files[hidden]{display:none}",
  ".nx-forms-file{display:flex;flex-wrap:wrap;align-items:center;gap:.25em .75em;font-size:.875em}",
  ".nx-forms-file-name{flex:1 1 12em;overflow-wrap:anywhere}",
  ".nx-forms-file progress{flex:0 0 8em;height:.5em;accent-color:currentColor}",
  ".nx-forms-file progress[hidden],.nx-forms-file button[hidden]{display:none}",
  ".nx-forms-file button{font:inherit;color:inherit;background:none;border:0;padding:0;text-decoration:underline;cursor:pointer}",
  ".nx-forms-files-live{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}",
].join("");
function uploadStyle() {
  if (document.getElementById(UPLOAD_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = UPLOAD_STYLE_ID;
  style.textContent = UPLOAD_STYLE;
  document.head.append(style);
}
function uploadSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1048576) return Math.round(bytes / 1024) + " KB";
  return (bytes / 1048576).toFixed(1) + " MB";
}
// The reason the route gave, in the error envelope every Nextly route
// answers a refusal with; none for an answer that is not one. A refusal of
// the file itself is a validation error, whose message is only "Validation
// failed.": its reason is the file's entry under \`data.errors\`.
function uploadReason(request) {
  try {
    const answer = JSON.parse(request.responseText);
    const error = answer && answer.error;
    const listed = error && error.data && Array.isArray(error.data.errors) ? error.data.errors : [];
    const entry = listed.find(item => item && item.path === "file") || listed[0];
    for (const message of [entry && entry.message, error && error.message]) {
      if (typeof message === "string" && message !== "") return message;
    }
  } catch {}
  return "";
}
// The route's refusal of the file itself, as its entry under
// \`data.errors\` gives it: its code (\`SIZE_EXCEEDED\`) and its own words, each
// "" where it gives none.
function uploadRefusal(request) {
  try {
    const error = JSON.parse(request.responseText).error;
    const listed = error && error.data && Array.isArray(error.data.errors) ? error.data.errors : [];
    const entry = listed.find(item => item && item.path === "file");
    if (entry) {
      return {
        code: typeof entry.code === "string" ? entry.code : "",
        message: typeof entry.message === "string" ? entry.message : "",
      };
    }
  } catch {}
  return { code: "", message: "" };
}
function uploadButton(words, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = words;
  button.setAttribute("aria-label", label);
  return button;
}
function uploadField(input) {
  const form = input.form;
  const name = input.getAttribute("name");
  const address = input.dataset.formsUpload;
  if (!form || !name || !address) return;
  const most = Number(input.dataset.formsMaxFiles) || (input.multiple ? Infinity : 1);
  const largest = Number(input.dataset.formsMaxSize) || Infinity;
  // The server's words for a file over the field's limit, in the page's
  // language, naming the limit; said for one it refuses for its size too.
  const tooLarge = input.dataset.formsSizeMessage || "This file is larger than this form takes.";
  const required = input.required;
  // The list and the live region are added when a file is first picked,
  // not when the field is readied: the page is still being hydrated then,
  // and a node added inside it would make the framework draw it again.
  const list = document.createElement("ul");
  list.className = "nx-forms-files";
  list.setAttribute("aria-label", "Files");
  list.hidden = true;
  const live = document.createElement("p");
  live.className = "nx-forms-files-live";
  live.setAttribute("aria-live", "polite");
  function placed() {
    if (list.isConnected) return;
    uploadStyle();
    input.after(list, live);
  }
  const rows = [];
  let held = false;
  // True while a picked file replaces the listed one, so a held send is not
  // made in the moment between the old file leaving and the new one arriving.
  let replacing = false;
  function say(words) {
    live.textContent = words;
  }
  // While any file is listed, the input posts nothing and asks for nothing:
  // the listed files' ids are the answer. With none, it is the plain input.
  function sync() {
    list.hidden = rows.length === 0;
    if (rows.length > 0) {
      input.removeAttribute("name");
      input.required = false;
    } else {
      input.setAttribute("name", name);
      input.required = required;
    }
  }
  const sendButtons = () =>
    form.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]');
  function holdSend() {
    held = true;
    for (const button of sendButtons()) {
      if (button.dataset.formsWords === undefined) {
        button.dataset.formsWords = button.textContent;
      }
      button.textContent = "Uploading files…";
    }
    say("Your form will send when your files finish uploading.");
  }
  function releaseSend() {
    held = false;
    for (const button of sendButtons()) {
      if (button.dataset.formsWords === undefined) continue;
      button.textContent = button.dataset.formsWords;
      delete button.dataset.formsWords;
    }
  }
  // Called whenever an upload ends: a held send goes once none still runs,
  // and stays unsent while one has failed.
  function settle() {
    if (!held || replacing || rows.some(row => row.state === "uploading")) return;
    releaseSend();
    // A failed file holds the send only while its field shows.
    if (!uploadsOutOfSight.has(input) && rows.some(row => row.state === "failed")) {
      say("Your form was not sent. Some files were not uploaded: try them again or remove them.");
      return;
    }
    for (const before of uploadsBeforeSend) before(form);
    // Called on the form, as a control named \`requestSubmit\` or \`submit\`
    // would stand in the form's own property of that name.
    if (HTMLFormElement.prototype.requestSubmit) HTMLFormElement.prototype.requestSubmit.call(form);
    else HTMLFormElement.prototype.submit.call(form);
  }
  function fail(row, words, passing) {
    row.state = "failed";
    row.bar.hidden = true;
    row.status.textContent = words;
    row.retry.hidden = !passing;
    say(row.file.name + " could not be uploaded: " + words);
    settle();
  }
  function done(row, id) {
    row.state = "done";
    row.bar.hidden = true;
    row.status.textContent = "Uploaded";
    const kept = document.createElement("input");
    kept.type = "hidden";
    kept.name = name;
    kept.value = id;
    row.item.append(kept);
    say(row.file.name + " uploaded");
    settle();
  }
  function send(row) {
    row.state = "uploading";
    row.retry.hidden = true;
    row.bar.hidden = false;
    row.bar.value = 0;
    row.status.textContent = "0%";
    say("Uploading " + row.file.name);
    const request = new XMLHttpRequest();
    row.request = request;
    const body = new FormData();
    body.append("field", name);
    body.append("file", row.file, row.file.name);
    request.upload.addEventListener("progress", event => {
      if (row.request !== request || !event.lengthComputable) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      row.bar.value = percent;
      row.status.textContent = percent + "%";
    });
    request.addEventListener("load", () => {
      if (row.request !== request) return;
      row.request = null;
      let id = "";
      try {
        const answer = JSON.parse(request.responseText);
        if (answer && typeof answer.fileId === "string") id = answer.fileId;
      } catch {}
      if (request.status >= 200 && request.status < 300 && id !== "") {
        done(row, id);
        return;
      }
      // A refusal of the file itself (its type, its size, the form's
      // limits) stands however often it is sent; a busy or failing server,
      // or too many uploads at once, may pass.
      const passing = request.status === 429 || request.status >= 500;
      // A file too large is named by the route's own words where it gives
      // them: they hold the field's limit now, which an author may have
      // lowered since the page was drawn, in the language its address names.
      const refused = uploadRefusal(request);
      const reason = refused.code === "SIZE_EXCEEDED" ? refused.message || tooLarge : uploadReason(request);
      fail(row, reason || (passing ? "The upload did not finish." : "This file was not accepted."), passing);
    });
    request.addEventListener("error", () => {
      if (row.request !== request) return;
      row.request = null;
      fail(row, "The upload did not finish. Check your connection and try again.", true);
    });
    request.open("POST", address);
    request.send(body);
  }
  function drop(row, moveFocus) {
    if (row.request) {
      const request = row.request;
      row.request = null;
      request.abort();
    }
    const index = rows.indexOf(row);
    rows.splice(index, 1);
    row.item.remove();
    sync();
    if (moveFocus) {
      say(row.file.name + " removed");
      const next = rows[index] || rows[index - 1];
      (next ? next.remove : input).focus();
    }
    settle();
  }
  function add(file) {
    const item = document.createElement("li");
    item.className = "nx-forms-file";
    const title = document.createElement("span");
    title.className = "nx-forms-file-name";
    title.textContent = file.name + " (" + uploadSize(file.size) + ")";
    const bar = document.createElement("progress");
    bar.max = 100;
    bar.value = 0;
    bar.setAttribute("aria-label", "Uploading " + file.name);
    const status = document.createElement("span");
    const retry = uploadButton("Try again", "Try uploading " + file.name + " again");
    retry.hidden = true;
    const remove = uploadButton("Remove", "Remove " + file.name);
    item.append(title, bar, status, retry, remove);
    list.append(item);
    const row = { file, item, bar, status, retry, remove, state: "uploading", request: null };
    retry.addEventListener("click", () => send(row));
    remove.addEventListener("click", () => drop(row, true));
    rows.push(row);
    sync();
    // Larger than the form takes: refused here rather than after sending it.
    if (file.size > largest) {
      fail(row, tooLarge, false);
      return;
    }
    send(row);
  }
  function picked() {
    const picked = Array.from(input.files || []);
    if (picked.length === 0) return;
    placed();
    // A field that takes one file takes the one picked last.
    replacing = true;
    if (most === 1) for (const row of rows.slice()) drop(row, false);
    for (const file of picked) {
      if (rows.length >= most) {
        say("This field takes at most " + most + " files.");
        break;
      }
      add(file);
    }
    replacing = false;
    input.value = "";
    settle();
  }
  input.addEventListener("change", picked);
  // A file picked before the field was readied (the module loads after the
  // page) is taken now, rather than left to the plain post.
  if (input.files && input.files.length > 0) picked();
  // Before any other listener on the form, so a held send reaches none of
  // them; the send made once the uploads end reaches them all.
  form.addEventListener("submit", event => {
    // Hidden, its files hold no send; one they held is let go, so the end of
    // its upload doesn't make it again after this one.
    if (uploadsOutOfSight.has(input)) {
      if (held) releaseSend();
      return;
    }
    const uploading = rows.some(row => row.state === "uploading");
    const failed = rows.find(row => row.state === "failed");
    if (!uploading && !failed) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (uploading) {
      holdSend();
      return;
    }
    say("Your form was not sent. Some files were not uploaded: try them again or remove them.");
    (failed.retry.hidden ? failed.remove : failed.retry).focus();
  }, true);
}
// Each file input is readied once, marked so a later pass skips it; the
// page may add forms after the module runs.
function readyUploads() {
  for (const input of document.querySelectorAll('input[type="file"][data-forms-upload]:not([data-forms-ready])')) {
    input.dataset.formsReady = "";
    uploadField(input);
  }
}
readyUploads();
new MutationObserver(readyUploads).observe(document.documentElement, { childList: true, subtree: true });
`;
