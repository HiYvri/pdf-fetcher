import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext, runInThisContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";

// Load just the modules exercised by the mocks, without starting Zotero.
const modules = new Map();
function loadSource(url) {
  if (!url.pathname.endsWith(".json")) url = new URL(url.href + ".ts");
  if (modules.has(url.href)) return modules.get(url.href);
  const source = readFileSync(url, "utf8");
  if (url.pathname.endsWith(".json")) return JSON.parse(source);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  });
  const exports = {};
  modules.set(url.href, exports);
  runInThisContext(`(function (exports, require) { ${outputText}\n })`, { filename: url.href })(
    exports, (specifier) => loadSource(new URL(specifier, url))
  );
  return exports;
}
const { AutoFetch } = loadSource(new URL("../src/modules/AutoFetch", import.meta.url));
const { PdfFetcher } = loadSource(new URL("../src/modules/PdfFetcher", import.meta.url));
const { Preferences } = loadSource(new URL("../src/modules/Preferences", import.meta.url));
const { JlylLogin } = loadSource(new URL("../src/modules/JlylLogin", import.meta.url));
const { JlylClient, JlylLoginRequiredError, JlylUnexpectedResponseError } = loadSource(new URL("../src/modules/JlylClient", import.meta.url));

const pref = "extensions.zotero.pdfFetcher.autoFetchEnabled";
const token = "extensions.zotero.pdfFetcher.token";
const tag = "fetching PDF";
const yes = [200, "application/json", "true"];
const no = [200, "application/json", "false"];
const miss = [500, "text/plain", "Failed to save an attachment"];
const saved = [201, "text/plain", "PDF"];
const response = (data = {}, code = 200) => ({
  status: 200,
  responseText: JSON.stringify({ code, data })
});
const match = (item, status = 2) => ({
  taskTitle: item.doi,
  taskStatus: status,
  uuid: "mock-task",
  resourceUuid: "mock-resource"
});

let nextID = 0;
function setup(t, { enabled = true, version = "10.0.7" } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const items = new Map();
  const library = { editable: true, filesEditable: true };
  const sessions = new Map();
  const values = new Map();
  const observers = new Map();
  const calls = { submit: [], list: [], account: [], url: [], imports: [], messages: [], logs: [], links: [],
    prompts: [], notices: [], loginWindows: [], tokens: [], actorQueries: [], actors: [] };
  const on = {};
  const normalized = (name, full) => full ? name : `extensions.zotero.${name}`;
  const prefs = {
    get: (name, full) => values.get(normalized(name, full)),
    set(name, value, full) {
      const key = normalized(name, full);
      if (values.get(key) === value) return;
      values.set(key, value);
      for (const { observed, listener } of observers.values()) {
        if (observed === key) listener(value);
      }
    },
    registerObserver(name, listener, full) {
      const id = Symbol();
      observers.set(id, { observed: normalized(name, full), listener });
      return id;
    },
    unregisterObserver: (id) => observers.delete(id)
  };
  runInNewContext(readFileSync(new URL("../addon/prefs.js", import.meta.url), "utf8"), {
    pref: (name, value) => prefs.set(name, value, true)
  });
  if (enabled) prefs.set(pref, true, true);
  prefs.set(token, "mock-token");

  class SaveSession {
    constructor(entries, action, id) {
      this.entries = entries;
      this._action = action;
      this.id = id;
      this.items = new Map();
    }
    async saveItems(target) {
      assert.equal(target, "L1");
      await this.waitForSave;
      this.items = new Map(this.entries);
      return [...this.items.values()];
    }
    getItemByConnectorKey(key) {
      return this.items.get(key);
    }
    async updateTags(tags) {
      for (const item of this.items.values()) {
        item.tags = new Map([...item.tags].filter(([, type]) => type === 1));
        for (const text of tags) item.addTag(text, 0);
        await item.saveTx();
      }
    }
  }
  function Check() {}
  function Download() {}
  Check.prototype.init = async function (request) {
    assert.ok(this instanceof Check);
    return request.result;
  };
  Download.prototype.init = async function (request) {
    assert.ok(this instanceof Download);
    return request.result;
  };
  const endpoints = {
    "/connector/hasAttachmentResolvers": Check,
    "/connector/saveAttachmentFromResolver": Download
  };

  globalThis.addon = { data: { alive: true } };
  const element = () => ({
    setAttribute() {}, addEventListener() {}, append() {}, before() {}, textContent: ""
  });
  function loginWindow() {
    const listeners = new Map();
    const storage = new Map();
    const content = { location: { origin: "https://jlyl.jlss.vip" },
      localStorage: { getItem: (key) => storage.get(key) } };
    const browser = { contentWindow: content, browsingContext: { currentWindowGlobal: {
      getActor(name) {
        assert.equal(name, "PdfFetcherLogin");
        return { async sendQuery(message) {
          calls.actorQueries.push(message);
          return content.location.origin === "https://jlyl.jlss.vip" ? storage.get("token") || "" : "";
        } };
      }
    } } };
    const doc = { createXULElement: element, getElementById: element,
      querySelector: () => browser };
    const win = { document: doc, storage, content, browser, closed: false, focused: 0,
      focus() { win.focused++; },
      addEventListener(name, callback) { listeners.set(name, callback); },
      close() { win.closed = true; listeners.get("unload")?.({ target: doc }); },
      load() { listeners.get("load")?.({ target: doc }); }
    };
    calls.loginWindows.push(win);
    return win;
  }
  const mainWindow = { openDialog() {
    if (on.openError) throw new Error("unavailable");
    return loginWindow();
  } };
  globalThis.Services = { prompt: {
    BUTTON_POS_0: 1, BUTTON_POS_1: 256, BUTTON_TITLE_IS_STRING: 127, BUTTON_TITLE_CANCEL: 2,
    confirmEx(...args) { calls.prompts.push(args); return on.confirm?.() ?? 1; },
    alert() {}
  } };
  globalThis.ChromeUtils = {
    registerWindowActor(name, options) { calls.actors.push({ name, options }); },
    unregisterWindowActor(name) { calls.actors.push({ removed: name }); }
  };
  globalThis.ztoolkit = {
    ProgressWindow: class {
      createLine(line) { calls.messages.push(line); return this; }
      show() {}
    },
    Dialog: class {
      constructor() { this.buttons = new Map(); this.window = { close() {} }; }
      addCell() { return this; }
      addButton(label, id, options) { this.buttons.set(id, options?.callback); return this; }
      open() { calls.notices.push(this); return this; }
    }
  };
  globalThis.Zotero = {
    version,
    getMainWindow: () => mainWindow,
    Prefs: prefs,
    Items: {
      exists: (id) => items.has(id),
      get: (id) => Array.isArray(id) ? id.map((i) => items.get(i)).filter(Boolean) : items.get(id)
    },
    Libraries: { get: () => library },
    Utilities: {
      extractIdentifiers: (text) => text.split(" ").filter(Boolean).map((id) => (
        id.startsWith("10.") ? { DOI: id } : id.startsWith("pmid:") ? { PMID: id.slice(5) } : { ISBN: id }
      ))
    },
    Server: { Connector: { SaveSession, SessionManager: sessions }, Endpoints: endpoints },
    debug: (line) => calls.logs.push(line),
    launchURL: (url) => calls.links.push(url),
    HTTP: {
      request(_method, url, options) {
        assert.match(url, /^https:\/\/api\.jlss\.vip\//);
        const kind = {
          "/search/trans": "submit", "/task/myHelpList": "list", "/task/clickDownload": "url",
          "/yhgl/user/userInfo": "account"
        }[new URL(url).pathname];
        const body = JSON.parse(options.body);
        calls.tokens.push(options.headers.token);
        calls[kind].push(body);
        return on[kind]?.(body) ?? {
          submit: response(), list: response({ dataList: [] }), account: response({ id: 1 }),
          url: response({ code: 0, data: "https://example.invalid/signed.pdf" })
        }[kind];
      }
    },
    Attachments: {
      async importFromURL(options) {
        calls.imports.push(options);
        await on.import?.(options);
        return attach(items.get(options.parentItemID), "pdf");
      }
    }
  };
  const drawWindow = () => {
    const lookup = {
      addItemsFromIdentifier(...args) {
        assert.equal(this, lookup);
        assert.equal(typeof args[2], "function");
        return lookup.result;
      }
    };
    return { Zotero_Lookup: lookup };
  };
  const win = drawWindow();
  const originals = [SaveSession.prototype.saveItems, Check.prototype.init, Download.prototype.init,
    win.Zotero_Lookup.addItemsFromIdentifier];
  AutoFetch.start();
  AutoFetch.registerWindow(win);
  t.after(async () => {
    addon.data.alive = false;
    JlylLogin.shutdown();
    AutoFetch.stop();
    t.mock.timers.tick(7000);
    await setImmediate();
  });

  function article(doi = "10.5555/mock", extra = "") {
    const id = ++nextID;
    const item = {
      id, key: `ITEM${id}`, libraryID: 1, doi, deleted: false, tags: new Map(), attachments: [],
      isRegularItem: () => true,
      isTopLevelItem: () => true,
      getField: (field) => ({ DOI: doi, extra, title: "Synthetic article" })[field],
      hasTag: (text) => item.tags.has(text),
      addTag: (text, type) => item.tags.set(text, type),
      removeTag: (text) => item.tags.delete(text),
      saveTx: async () => {},
      getAttachments: () => item.attachments
    };
    items.set(id, item);
    return item;
  }
  function attach(item, type) {
    const attachment = { id: ++nextID, isPDFAttachment: () => type === "pdf" || type === "linkedPDF" };
    items.set(attachment.id, attachment);
    item.attachments.push(attachment.id);
    return attachment;
  }
  function lookup(value, pending, { target = win, child = false } = {}) {
    const entry = target.Zotero_Lookup;
    entry.result = Promise.resolve(pending);
    const result = entry.addItemsFromIdentifier({ value }, child, () => {});
    assert.equal(result, entry.result);
    return result;
  }
  function connector(entries, action = "saveItems") {
    const session = new SaveSession(entries, action, `SESSION${++nextID}`);
    sessions.set(session.id, session);
    return session;
  }
  function resolve(session, itemID, result, Endpoint = Check) {
    const endpoint = new Endpoint();
    const data = { sessionID: session.id, itemID };
    const args = endpoint.init.length === 1 ? [{ data, result }] : [data, () => {}];
    return endpoint.init(...args);
  }
  return { calls, on, win, originals, SaveSession, Check, Download, lookup, connector, resolve,
    attach, article, sessions, items, library, prefs, observers, drawWindow,
    toggle: (enabled) => prefs.set(pref, enabled, true),
    tick: async (ms = 7000) => { t.mock.timers.tick(ms); await setImmediate(); }
  };
}

test("T01 default off for both sources; manual works", async (t) => {
  const e = setup(t, { enabled: false });
  const item = e.article();
  await e.lookup(item.doi, [item]);
  const session = e.connector([["a", item]]);
  await session.saveItems("L1");
  assert.equal(await e.resolve(session, "a", no), no);
  assert.equal(e.calls.submit.length, 0);
  const manual = PdfFetcher.submitSelectedItems([item]);
  assert.equal(e.calls.submit.length, 1);
  await setImmediate();
  await e.tick();
  await manual;
  assert.equal(e.calls.list.length, 1);
});

test("T02 lookup waits for native completion", async (t) => {
  const e = setup(t);
  const pending = Promise.withResolvers();
  const original = e.lookup("10.5555/mock", pending.promise);
  await e.tick(70000);
  assert.equal(e.calls.submit.length, 0);
  pending.resolve([]);
  assert.deepEqual(await original, []);
});

test("T03 completed lookup with PDF does not submit", async (t) => {
  const e = setup(t);
  const item = e.article();
  e.attach(item, "pdf");
  await e.lookup(item.doi, [item]);
  assert.equal(e.calls.submit.length, 0);
});

test("T04 DOI and PMID: immediate pending state, one check at seven seconds, correct import", async (t) => {
  const e = setup(t, { version: "10.0.8" });
  const a = e.article();
  const b = e.article("", "PMID: 123456");
  e.on.list = () => response({ dataList: [match(a), { ...match(b), taskTitle: "123456" }] });
  await e.lookup(a.doi, [a]);
  await e.lookup("pmid:123456", [b]);
  await setImmediate();
  assert.deepEqual(e.calls.submit, [{ content: a.doi }]);
  assert.equal(a.tags.get(tag), 1);
  await e.tick(6999);
  assert.equal(e.calls.list.length, 0);
  await e.tick(1);
  assert.deepEqual(e.calls.submit, [{ content: a.doi }, { content: "123456" }]);
  assert.equal(e.calls.list.length, 1);
  assert.equal(e.calls.imports[0].parentItemID, a.id);
  assert.equal(a.hasTag(tag), false);
  await e.tick();
  await e.tick(60000);
  assert.equal(e.calls.list.length, 2);
  assert.deepEqual(e.calls.imports.map((options) => options.parentItemID), [a.id, b.id]);
});

test("T05/T06 Connector save and available resolver do not submit", async (t) => {
  const e = setup(t);
  const item = e.article();
  const session = e.connector([["a", item]]);
  await session.saveItems("L1");
  assert.equal(e.calls.submit.length, 0);
  assert.equal(await e.resolve(session, "a", yes), yes);
  const pending = Promise.withResolvers();
  const original = e.resolve(session, "a", pending.promise, e.Download);
  await e.tick(70000);
  assert.equal(e.calls.submit.length, 0);
  pending.resolve(saved);
  assert.equal(await original, saved);
});

test("T07/T08/T09 Connector distinguishes native outcomes and maps batch items", async (t) => {
  const e = setup(t, { version: "10.1.0" });
  const a = e.article("10.5555/a");
  const b = e.article("10.5555/b");
  const c = e.article("10.5555/c");
  const session = e.connector([["a", a], ["b", b], ["c", c]]);
  await session.saveItems("L1");
  assert.equal(await e.resolve(session, "b", yes), yes);
  assert.equal(await e.resolve(session, "b", saved, e.Download), saved);
  assert.equal(await e.resolve(session, "a", no), no);
  assert.equal(await e.resolve(session, "c", yes), yes);
  assert.equal(await e.resolve(session, "c", miss, e.Download), miss);
  assert.deepEqual(e.calls.submit, [{ content: a.doi }]);
  await setImmediate();
  await e.tick();
  assert.deepEqual(e.calls.submit, [{ content: a.doi }, { content: c.doi }]);
  await e.tick();
});

test("T10 missing/untracked sessions, unknown result and rejection preserve native semantics", async (t) => {
  const e = setup(t);
  const item = e.article();
  const session = e.connector([["a", item]]);
  await session.saveItems("L1");
  const error = new Error("native resolver error");
  await assert.rejects(e.resolve(session, "a", Promise.reject(error), e.Download), (err) => err === error);
  const unknown = [500, "text/plain", "Different failure"];
  assert.equal(await e.resolve(session, "a", unknown, e.Download), unknown);
  e.sessions.delete(session.id);
  const lost = [400, "application/json", '{"error":"SESSION_NOT_FOUND"}'];
  assert.equal(await e.resolve(session, "a", lost), lost);
  const snapshot = e.connector([["a", item]], "saveSnapshot");
  await snapshot.saveItems("L1");
  assert.equal(await e.resolve(snapshot, "a", no), no);
  assert.equal(e.calls.submit.length, 0);
  assert.ok(e.calls.logs.length);
});

test("T11/T12 manual and auto share a lock; only manual checks pending entries", async (t) => {
  const e = setup(t);
  const item = e.article();
  const session = e.connector([["a", item]]);
  await session.saveItems("L1");
  const pending = Promise.withResolvers();
  e.on.submit = () => pending.promise;
  const manual = PdfFetcher.submitSelectedItems([item]);
  await e.resolve(session, "a", no);
  await e.resolve(session, "a", no);
  await PdfFetcher.submitSelectedItems([item]);
  assert.equal(e.calls.submit.length, 1);
  pending.resolve(response());
  await setImmediate();
  await e.tick();
  await manual;
  assert.equal(item.hasTag(tag), true);
  await e.lookup(item.doi, [item]);
  assert.equal(e.calls.list.length, 1);
  e.on.list = () => response({ dataList: [match(item)] });
  await PdfFetcher.submitSelectedItems([item]);
  await e.tick(70000);
  assert.equal(e.calls.submit.length, 1);
  assert.equal(e.calls.list.length, 2);
  assert.equal(e.calls.imports.length, 1);
  assert.equal(item.hasTag(tag), false);
});

test("T13 query and download failures keep confirmed submissions pending", async (t) => {
  const e = setup(t);
  const item = e.article();
  e.on.list = () => { throw new Error("synthetic query failure"); };
  await e.lookup(item.doi, [item]);
  await setImmediate();
  await e.tick();
  assert.equal(item.hasTag(tag), true);
  e.on.list = () => response({ dataList: [match(item)] });
  e.on.import = () => { throw new Error("https://example.invalid/?signature=secret"); };
  await PdfFetcher.submitSelectedItems([item]);
  assert.equal(item.hasTag(tag), true);
  assert.equal(e.calls.submit.length, 1);
  assert.doesNotMatch(JSON.stringify([e.calls.logs, e.calls.messages]), /signature|secret/);
});

test("T14 rechecks immediately before import when the user adds a PDF", async (t) => {
  const e = setup(t);
  const item = e.article();
  const url = Promise.withResolvers();
  e.on.list = () => response({ dataList: [match(item)] });
  e.on.url = () => url.promise;
  await e.lookup(item.doi, [item]);
  await setImmediate();
  await e.tick();
  assert.equal(e.calls.url.length, 1);
  e.attach(item, "pdf");
  url.resolve(response({ code: 0, data: "https://example.invalid/signed.pdf" }));
  await setImmediate();
  assert.equal(e.calls.imports.length, 0);
  assert.equal(item.hasTag(tag), false);
});

test("T15 only PDF file records block fetch, even if the file is unavailable", async (t) => {
  const e = setup(t);
  const a = e.article("10.5555/link");
  e.attach(a, "pdfURL");
  e.attach(a, "htmlSnapshot");
  const b = e.article("10.5555/local");
  e.attach(b, "linkedPDF");
  const c = e.article("10.5555/not-synced");
  e.attach(c, "pdf").fileExists = () => false;
  await e.lookup(a.doi + " " + b.doi + " " + c.doi, [a, b, c]);
  assert.deepEqual(e.calls.submit, [{ content: a.doi }]);
  await setImmediate();
  await e.tick();
  assert.equal(e.calls.submit.length, 1);
});

test("T16 other additions, child lookup and mixed input do not submit", async (t) => {
  const e = setup(t);
  const synced = e.article();
  const imported = e.article();
  const manuallyAdded = e.article();
  manuallyAdded.doi = "10.5555/edited";
  await e.lookup("9781234567890", [synced]);
  await e.lookup("10.5555/example 9781234567890", [imported]);
  await e.lookup("10.5555/example", [manuallyAdded], { child: true });
  assert.equal(e.calls.submit.length, 0);
});

test("T17 switch off during submit and seven-second wait, leaves manual available", async (t) => {
  const e = setup(t);
  const a = e.article("10.5555/a");
  const b = e.article("10.5555/b");
  const pending = Promise.withResolvers();
  e.on.submit = () => pending.promise;
  await e.lookup(a.doi + " " + b.doi, [a, b]);
  e.toggle(false);
  pending.resolve(response());
  await setImmediate();
  assert.equal(a.hasTag(tag), true);
  await e.tick();
  assert.equal(e.calls.submit.length, 1);
  assert.equal(e.calls.list.length, 0);
  await PdfFetcher.submitSelectedItems([a]);
  assert.equal(e.calls.submit.length, 1);
  assert.equal(e.calls.list.length, 1);

  e.toggle(true);
  const c = e.article("10.5555/c");
  await e.lookup(c.doi, [c]);
  await setImmediate();
  assert.equal(c.hasTag(tag), true);
  e.toggle(false);
  await e.tick();
  assert.equal(e.calls.list.length, 1);
});

test("T18 switching back on cannot revive lookup or Connector callbacks", async (t) => {
  const e = setup(t);
  const a = e.article("10.5555/a");
  const lookup = Promise.withResolvers();
  const connector = Promise.withResolvers();
  const session = e.connector([["a", a]]);
  await session.saveItems("L1");
  const one = e.lookup(a.doi, lookup.promise);
  const two = e.resolve(session, "a", connector.promise, e.Download);
  e.toggle(false);
  const whileOff = e.article("10.5555/while-off");
  await e.lookup(whileOff.doi, [whileOff]);
  e.toggle(true);
  lookup.resolve([a]);
  connector.resolve(miss);
  await Promise.all([one, two]);
  assert.equal(e.calls.submit.length, 0);
  const b = e.article("10.5555/b");
  await e.lookup(b.doi, [b]);
  assert.deepEqual(e.calls.submit, [{ content: b.doi }]);
  await setImmediate();
  await e.tick();
});

test("T19 multiwindow hooks restore safely; shutdown/reload cannot revive in-flight callbacks", async (t) => {
  const e = setup(t);
  const lookup = e.win.Zotero_Lookup.addItemsFromIdentifier;
  const connector = e.Check.prototype.init;
  AutoFetch.start();
  AutoFetch.registerWindow(e.win);
  assert.equal(e.Check.prototype.init, connector);
  assert.equal(e.Check.prototype.init.length, 1);
  assert.equal(e.win.Zotero_Lookup.addItemsFromIdentifier, lookup);
  const other = e.drawWindow();
  const otherOriginal = other.Zotero_Lookup.addItemsFromIdentifier;
  AutoFetch.registerWindow(other);
  AutoFetch.unregisterWindow(other);
  assert.equal(other.Zotero_Lookup.addItemsFromIdentifier, otherOriginal);

  const pending = Promise.withResolvers();
  const item = e.article();
  const original = e.lookup(item.doi, pending.promise);
  const wrapperFromAnotherPlugin = function (request) {
    return connector.call(this, request);
  };
  e.Check.prototype.init = wrapperFromAnotherPlugin;
  addon.data.alive = false;
  AutoFetch.stop();
  assert.equal(e.observers.size, 0);
  assert.equal(e.Check.prototype.init, wrapperFromAnotherPlugin);
  assert.equal(e.SaveSession.prototype.saveItems, e.originals[0]);
  assert.equal(e.Download.prototype.init, e.originals[2]);
  assert.equal(e.win.Zotero_Lookup.addItemsFromIdentifier, e.originals[3]);
  addon.data.alive = true;
  AutoFetch.start();
  AutoFetch.registerWindow(e.win);
  pending.resolve([item]);
  assert.deepEqual(await original, [item]);
  assert.equal(e.calls.submit.length, 0);
});

test("T20 missing or rejected token retains the batch; new token restarts it", async (t) => {
  const e = setup(t);
  e.prefs.set(token, "");
  const a = e.article("10.5555/a");
  const b = e.article("10.5555/b");
  await e.lookup(a.doi + " " + b.doi, [a, b]);
  await setImmediate();
  await e.lookup(b.doi, [b]);
  assert.equal(e.calls.submit.length, 0);
  assert.equal(e.calls.notices.length, 1);

  e.on.submit = () => response({}, 501);
  e.prefs.set(token, "stale");
  await setImmediate();
  await e.lookup(a.doi + " " + b.doi, [a, b]);
  await setImmediate();
  assert.equal(e.calls.submit.length, 1);
  assert.equal(e.calls.notices.length, 2);
  delete e.on.submit;
  e.prefs.set(token, "new-token");
  await setImmediate();
  const c = e.article("10.5555/c");
  await e.lookup(c.doi, [c]);
  assert.deepEqual(e.calls.submit.map((body) => body.content), [a.doi, a.doi]);
  await setImmediate();
  await e.tick();
  assert.equal(e.calls.list.length, 1);
  await e.tick();
  await e.tick();
  assert.deepEqual(e.calls.submit.map((body) => body.content), [a.doi, a.doi, b.doi, c.doi]);
});

test("T21 read-only, deleted, and moved items cannot receive a PDF", async (t) => {
  const e = setup(t);
  const a = e.article("10.5555/a");
  e.library.filesEditable = false;
  await e.lookup(a.doi, [a]);
  assert.equal(e.calls.submit.length, 0);

  e.library.filesEditable = true;
  const b = e.article("10.5555/b");
  const c = e.article("10.5555/c");
  await e.lookup(a.doi + " " + b.doi + " " + c.doi, [a, b, c]);
  e.items.delete(a.id);
  b.deleted = true;
  c.libraryID = 2;
  await setImmediate();
  await e.tick();
  assert.equal(e.calls.submit.length, 1);
  assert.equal(e.calls.list.length, 0);
  assert.equal(e.calls.imports.length, 0);
});

test("T22 Connector tag and collection update preserves pending tag", async (t) => {
  const e = setup(t);
  const item = e.article();
  const session = e.connector([["a", item]]);
  await session.saveItems("L1");
  await e.resolve(session, "a", no);
  await setImmediate();
  await session.updateTags(["review"]);
  assert.equal(item.tags.get(tag), 1);
  assert.equal(item.tags.get("review"), 0);
  await e.tick();
  await e.resolve(session, "a", no);
  assert.equal(e.calls.submit.length, 1);
});

test("settings distinguish missing, valid, expired and unverifiable credentials", async (t) => {
  const e = setup(t);
  const status = {};
  const win = { document: { getElementById: (id) => ({
    "pdf-fetcher-token": {}, "pdf-fetcher-login-status": status
  })[id] } };
  e.prefs.set(token, "");
  Preferences.registerPrefsScripts(win);
  assert.equal(status.textContent, "未登录");
  assert.equal(e.calls.list.length, 0);
  e.prefs.set(token, "saved");
  for (const [result, expected] of [
    [response({}), "已登录"], [response({}, 501), "登录已失效，请重新登录"],
    [response({ dataList: null }), "暂时无法确认登录状态"]
  ]) {
    e.on.list = () => result;
    Preferences.registerPrefsScripts(win);
    assert.equal(status.textContent, "正在验证…");
    await setImmediate();
    assert.equal(status.textContent, expected);
  }
  assert.equal(e.calls.submit.length, 0);
});

test("settings reuse the verified login and check a manually saved token", async (t) => {
  const e = setup(t);
  e.prefs.set(token, "");
  const button = () => Object.assign(new EventTarget(), { hasAttribute: () => false, setAttribute() {} });
  const login = button(), save = button(), status = {}, input = {};
  const fields = { "pdf-fetcher-token": input, "pdf-fetcher-login-status": status,
    "pdf-fetcher-login": login, "pdf-fetcher-save": save };
  Preferences.registerPrefsScripts({ document: { getElementById: (id) => fields[id] } });
  login.dispatchEvent(new Event("command"));
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "candidate");
  await e.tick(1000);
  assert.equal(status.textContent, "已登录");
  assert.equal(e.calls.list.length, 2);
  Preferences.lastActionAt = 0;
  input.value = "expired";
  e.on.list = () => response({}, 501);
  save.dispatchEvent(new Event("command"));
  await setImmediate();
  assert.equal(status.textContent, "登录已失效，请重新登录");
  Preferences.lastActionAt = 0;
});

test("clearing the token supersedes an unfinished status check", async (t) => {
  const e = setup(t);
  const pending = Promise.withResolvers();
  e.on.list = () => pending.promise;
  const clear = Object.assign(new EventTarget(), { hasAttribute: () => false, setAttribute() {} });
  const status = {};
  const fields = { "pdf-fetcher-token": {}, "pdf-fetcher-login-status": status,
    "pdf-fetcher-clear-token": clear };
  Preferences.registerPrefsScripts({ document: { getElementById: (id) => fields[id] } });
  clear.dispatchEvent(new Event("command"));
  assert.equal(status.textContent, "未登录");
  pending.resolve(response({ dataList: [] }));
  await setImmediate();
  assert.equal(status.textContent, "未登录");
});

test("T23 settings open link and persist switch instantly", async (t) => {
  const e = setup(t, { enabled: false });
  function prefsWindow() {
    const fields = new Map(["token", "auto-fetch", "project"].map((id) => {
      const el = new EventTarget();
      const attributes = new Map();
      el.hasAttribute = (name) => attributes.has(name);
      el.setAttribute = (name, value) => attributes.set(name, value);
      return [`pdf-fetcher-${id}`, el];
    }));
    return { document: { getElementById: (id) => fields.get(id) }, fields };
  }
  const first = prefsWindow();
  Preferences.registerPrefsScripts(first);
  const checkbox = first.fields.get("pdf-fetcher-auto-fetch");
  assert.equal(checkbox.checked, false);
  checkbox.checked = true;
  checkbox.dispatchEvent(new Event("change"));
  assert.equal(e.prefs.get(pref, true), true);
  const second = prefsWindow();
  Preferences.registerPrefsScripts(second);
  assert.equal(second.fields.get("pdf-fetcher-auto-fetch").checked, true);
  second.fields.get("pdf-fetcher-project").dispatchEvent(new Event("click"));
  assert.deepEqual(e.calls.links, ["https://github.com/HiYvri/pdf-fetcher"]);
});

test("unsupported app version and missing Connector API leave native methods alone", async (t) => {
  const e = setup(t, { version: "11.0.0" });
  assert.equal(e.Check.prototype.init, e.originals[1]);
  assert.equal(e.win.Zotero_Lookup.addItemsFromIdentifier, e.originals[3]);
  AutoFetch.stop();
  Zotero.version = "10.1.0";
  delete Zotero.Server.Endpoints["/connector/saveAttachmentFromResolver"];
  AutoFetch.start();
  assert.equal(e.Check.prototype.init, e.originals[1]);
  assert.equal(e.SaveSession.prototype.saveItems, e.originals[0]);
  assert.ok(e.calls.logs.some((line) => line.includes("hooks unavailable")));
});

test("expired Connector tracking is forgotten without assuming a miss", async (t) => {
  const e = setup(t);
  const item = e.article();
  const session = e.connector([["a", item]]);
  await session.saveItems("L1");
  await e.tick(11 * 60 * 1000);
  await e.resolve(session, "a", no);
  assert.equal(e.calls.submit.length, 0);
});

test("L01 official login is single-flight and commits only after the closed-window check", async (t) => {
  const e = setup(t);
  const login = JlylLogin.open();
  assert.equal(JlylLogin.open(), login);
  const win = e.calls.loginWindows[0];
  assert.equal(win.focused, 1);
  win.load();
  win.storage.set("token", JSON.stringify("new-session"));
  e.on.list = () => {
    assert.equal(e.prefs.get(token), "mock-token");
    assert.equal(win.closed, e.calls.list.length === 2);
    return response({ dataList: [] });
  };
  await e.tick(1000);
  assert.equal(await login, true);
  assert.equal(e.prefs.get(token), "new-session");
  assert.deepEqual(e.calls.tokens, ["new-session", "new-session"]);
});

test("L02 cancelling a login preserves old preferences and permits a fresh login", async (t) => {
  const e = setup(t);
  const first = JlylLogin.open();
  e.calls.loginWindows[0].load();
  e.calls.loginWindows[0].close();
  assert.equal(await first, false);
  assert.equal(e.prefs.get(token), "mock-token");
  const second = JlylLogin.open();
  const win = e.calls.loginWindows[1];
  win.load();
  win.storage.set("token", "plain-token");
  await e.tick(1000);
  assert.equal(await second, true);
});

test("L03 cancellation during validation cannot commit or close a subsequent login", async (t) => {
  const e = setup(t);
  const pending = Promise.withResolvers();
  e.on.list = () => pending.promise;
  const first = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "candidate");
  await e.tick(1000);
  win.close();
  assert.equal(await first, false);
  const second = JlylLogin.open();
  pending.resolve(response({ dataList: [] }));
  await setImmediate();
  assert.equal(e.prefs.get(token), "mock-token");
  assert.equal(e.calls.list.length, 1);
  assert.equal(e.calls.loginWindows[1].closed, false);
  JlylLogin.cancel();
  assert.equal(await second, false);
});

test("L04 failed post-close validation preserves the old token without logging secrets", async (t) => {
  const e = setup(t);
  const login = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "secret-candidate");
  e.on.list = () => e.calls.list.length === 1 ? response({ dataList: [] })
    : response({ message: "secret-candidate" }, 500);
  await e.tick(1000);
  assert.equal(await login, false);
  assert.equal(win.closed, true);
  assert.equal(e.prefs.get(token), "mock-token");
  assert.doesNotMatch(JSON.stringify([e.calls.logs, e.calls.messages]), /secret-candidate/);
});

test("L05 login reads only the official origin and waits for a new candidate after 501", async (t) => {
  const e = setup(t);
  const login = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  win.content.location.origin = "https://unrelated.invalid";
  win.storage.set("token", "wrong-origin");
  await e.tick(1000);
  assert.equal(e.calls.list.length, 0);
  win.content.location.origin = "https://jlyl.jlss.vip";
  e.on.list = () => response({}, 501);
  await e.tick(1000);
  await e.tick(5000);
  assert.equal(e.calls.list.length, 1);
  assert.equal(e.prefs.get(token), "mock-token");
  delete e.on.list;
  win.storage.set("token", "new-candidate");
  await e.tick(1000);
  assert.equal(await login, true);
  assert.equal(e.calls.list.length, 3);
});

test("empty help response cannot override an expired account in settings or login", async (t) => {
  const e = setup(t);
  e.on.list = () => response({});
  e.on.account = () => response({}, 501);
  const status = {};
  Preferences.registerPrefsScripts({ document: { getElementById: (id) => ({
    "pdf-fetcher-token": {}, "pdf-fetcher-login-status": status
  })[id] } });
  await setImmediate();
  assert.equal(status.textContent, "登录已失效，请重新登录");
  const login = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "stale");
  await e.tick(1000);
  assert.equal(win.closed, false);
  assert.equal(e.prefs.get(token), "mock-token");
  delete e.on.account;
  win.storage.set("token", "fresh");
  await e.tick(1000);
  assert.equal(await login, true);
  assert.equal(e.prefs.get(token), "fresh");
  assert.equal(e.calls.submit.length, 0);
});

test("empty help and empty account cannot prove authentication", async (t) => {
  const e = setup(t);
  e.on.list = () => response({});
  e.on.account = () => response({});
  await assert.rejects(JlylClient.listTasks("candidate"), JlylUnexpectedResponseError);
});

test("L06 an empty help response requires account checks before and after closing", async (t) => {
  const e = setup(t);
  const login = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "new-candidate");
  e.on.list = () => response({});
  await e.tick(1000);
  assert.equal(await login, true);
  assert.equal(e.calls.list.length, 2);
  assert.equal(e.calls.account.length, 2);
  assert.deepEqual(e.calls.tokens, Array(4).fill("new-candidate"));
  assert.equal(e.prefs.get(token), "new-candidate");
});

test("L06 malformed task lists never validate a login, but empty lists are valid", async (t) => {
  const e = setup(t);
  for (const data of [null, [], { unexpected: true }, { dataList: null }, { dataList: [null] }, { dataList: ["row"] }]) {
    e.on.list = () => response(data);
    await assert.rejects(JlylClient.listTasks("candidate"), JlylUnexpectedResponseError);
  }
  e.on.list = () => response({ dataList: [] });
  assert.deepEqual(await JlylClient.listTasks("candidate"), []);
});

test("L07 only explicit authentication failure requests login", async (t) => {
  const e = setup(t);
  for (const result of [
    { status: 403, responseText: JSON.stringify({ code: 403 }) },
    { status: 200, responseText: "<!doctype html>upstream error" },
    { status: 502, responseText: "bad gateway" },
    response({}, 500)
  ]) {
    e.on.list = () => result;
    await assert.rejects(JlylClient.listTasks(), JlylUnexpectedResponseError);
  }
  for (const result of [{ status: 401, responseText: "" }, response({}, 501)]) {
    e.on.list = () => result;
    await assert.rejects(JlylClient.listTasks(), JlylLoginRequiredError);
  }
  e.on.list = () => { throw new Error("offline"); };
  await assert.rejects(JlylClient.listTasks(), /offline/);
  assert.equal(e.calls.loginWindows.length, 0);
});

test("L08 manual batch logs in once, resumes the interrupted item and processes the remainder", async (t) => {
  const e = setup(t);
  e.prefs.set(token, "");
  e.on.confirm = () => 0;
  const a = e.article("10.5555/login-a");
  const b = e.article("10.5555/login-b");
  const batch = PdfFetcher.submitSelectedItems([a, b]);
  await setImmediate();
  assert.equal(e.calls.submit.length, 0);
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "new-session");
  await e.tick(1000);
  await e.tick();
  await e.tick();
  await batch;
  assert.equal(e.calls.prompts.length, 1);
  assert.equal(e.calls.loginWindows.length, 1);
  assert.deepEqual(e.calls.submit.map(b => b.content), [a.doi, b.doi]);
});

test("L09 manual cancel ends the entire batch and preserves a legacy pending tag", async (t) => {
  const e = setup(t);
  e.prefs.set(token, "");
  const a = e.article();
  a.addTag(tag, 1);
  const b = e.article("10.5555/not-submitted");
  await PdfFetcher.submitSelectedItems([a, b]);
  assert.equal(e.calls.prompts.length, 1);
  assert.equal(e.calls.submit.length, 0);
  assert.equal(e.calls.loginWindows.length, 0);
  assert.equal(a.hasTag(tag), true);
  e.on.confirm = () => 0;
  const again = PdfFetcher.submitSelectedItems([a, b]);
  await setImmediate();
  e.calls.loginWindows[0].load();
  e.calls.loginWindows[0].close();
  await again;
  assert.equal(e.calls.submit.length, 0);
  assert.equal(a.hasTag(tag), true);
});

test("L10 failed authentication after login ends a batch without a second login loop", async (t) => {
  const e = setup(t);
  e.on.submit = () => response({}, 501);
  e.on.confirm = () => 0;
  const a = e.article();
  const b = e.article("10.5555/not-submitted");
  const batch = PdfFetcher.submitSelectedItems([a, b]);
  await setImmediate();
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "new-session");
  await e.tick(1000);
  await batch;
  assert.equal(e.calls.submit.length, 2);
  assert.equal(e.calls.prompts.length, 1);
  assert.equal(e.calls.loginWindows.length, 1);
  assert.equal(b.hasTag(tag), false);
});

for (const stage of ["list", "url"]) {
  test(`L11 auto ${stage} expiry resumes the submitted task without submitting twice`, async (t) => {
    const e = setup(t);
    const a = e.article("10.5555/auto-a");
    const b = e.article("10.5555/auto-b");
    e.on.list = () => response({ dataList: [match(a), match(b)] });
    e.on[stage] = () => response({}, 501);
    await e.lookup(a.doi + " " + b.doi, [a, b]);
    await setImmediate();
    await e.tick();
    assert.equal(e.calls.notices.length, 1);
    assert.equal(e.calls.loginWindows.length, 0);
    assert.equal(a.hasTag(tag), true);
    e.on.list = () => response({ dataList: [match(a), match(b)] });
    delete e.on.url;
    e.calls.notices[0].buttons.get("login")();
    const win = e.calls.loginWindows[0];
    win.load();
    win.storage.set("token", "new-session");
    await e.tick(1000);
    await e.tick();
    assert.deepEqual(e.calls.submit.map(b => b.content), [a.doi, b.doi]);
    assert.deepEqual(e.calls.imports.map(o => o.parentItemID), [a.id, b.id]);
    assert.equal(a.hasTag(tag), false);
  });
}

test("L12 paused automatic queue keeps new items and rechecks PDF and library state on resume", async (t) => {
  const e = setup(t);
  e.prefs.set(token, "");
  const a = e.article("10.5555/a");
  const b = e.article("10.5555/b");
  const c = e.article("10.5555/c");
  const d = e.article("10.5555/d");
  await e.lookup([a, b, c].map(i => i.doi).join(" "), [a, b, c]);
  await setImmediate();
  await e.lookup(d.doi, [d]);
  e.attach(a, "pdf");
  b.deleted = true;
  c.libraryID = 2;
  e.prefs.set(token, "new-token");
  await setImmediate();
  assert.deepEqual(e.calls.submit.map(b => b.content), [d.doi]);
  assert.equal(e.calls.notices.length, 1);
});

test("L13 disabling automatic fetch while paused prevents login completion from restarting it", async (t) => {
  const e = setup(t);
  e.prefs.set(token, "");
  const a = e.article();
  await e.lookup(a.doi, [a]);
  await setImmediate();
  e.calls.notices[0].buttons.get("login")();
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "new-session");
  e.toggle(false);
  await e.tick(1000);
  assert.equal(e.calls.submit.length, 0);
  e.toggle(true);
  await e.tick();
  assert.equal(e.calls.submit.length, 0);
});

test("L14 uncertain submissions are not automatically retried after token replacement", async (t) => {
  const e = setup(t);
  const a = e.article();
  e.on.submit = () => { throw new Error("response lost"); };
  await e.lookup(a.doi, [a]);
  await setImmediate();
  delete e.on.submit;
  e.prefs.set(token, "new-token");
  await e.lookup(a.doi, [a]);
  await e.tick();
  assert.equal(e.calls.submit.length, 1);
  assert.equal(e.calls.notices.length, 0);
});

test("L15 unavailable embedded browser leaves manual token settings usable", async (t) => {
  const e = setup(t);
  e.on.openError = true;
  assert.equal(await JlylLogin.open(), false);
  assert.equal(e.prefs.get(token), "mock-token");
  assert.equal(e.calls.list.length, 0);
});

test("L16 remote login works without a parent-process contentWindow and releases its actor", async (t) => {
  const e = setup(t);
  const login = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  delete win.browser.contentWindow;
  win.storage.set("token", JSON.stringify("remote-session"));
  await e.tick(1000);
  assert.equal(await login, true);
  assert.equal(e.prefs.get(token), "remote-session");
  assert.deepEqual(e.calls.actors[0], {
    name: "PdfFetcherLogin",
    options: { child: { esModuleURI: "chrome://pdf-fetcher/content/loginActor.mjs" },
      matches: ["https://jlyl.jlss.vip/*"], allFrames: false }
  });
  assert.deepEqual(e.calls.actorQueries, ["pdf-fetcher:readToken"]);
  JlylLogin.shutdown();
  assert.deepEqual(e.calls.actors.at(-1), { removed: "PdfFetcherLogin" });
});

test("L17 older nonremote browsers retain the direct-window fallback", async (t) => {
  const e = setup(t);
  delete ChromeUtils.registerWindowActor;
  const login = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  win.storage.set("token", "nonremote-session");
  await e.tick(1000);
  assert.equal(await login, true);
  assert.equal(e.calls.actorQueries.length, 0);
});

test("L18 login actor answers only its explicit query at the official origin", () => {
  const source = readFileSync(new URL("../addon/content/loginActor.mjs", import.meta.url), "utf8");
  const Actor = runInNewContext(source.replace("export class", "class") + "; PdfFetcherLoginChild;", {
    JSWindowActorChild: class {}
  });
  const actor = new Actor();
  let reads = 0;
  actor.contentWindow = { location: { origin: "https://unrelated.invalid" },
    localStorage: { getItem() { reads++; return "mock-session"; } } };
  assert.equal(actor.receiveMessage({ name: "pdf-fetcher:readToken" }), "");
  actor.contentWindow.location.origin = "https://jlyl.jlss.vip";
  assert.equal(actor.receiveMessage({ name: "other-message" }), "");
  assert.equal(reads, 0);
  assert.equal(actor.receiveMessage({ name: "pdf-fetcher:readToken" }), "mock-session");
  assert.equal(reads, 1);
});

test("L19 cancellation during an actor query cannot send the returned credential", async (t) => {
  const e = setup(t);
  const pending = Promise.withResolvers();
  const login = JlylLogin.open();
  const win = e.calls.loginWindows[0];
  win.load();
  win.browser.browsingContext.currentWindowGlobal.getActor = () => ({ sendQuery: () => pending.promise });
  await e.tick(1000);
  win.close();
  assert.equal(await login, false);
  pending.resolve("cancelled-session");
  await setImmediate();
  assert.equal(e.calls.list.length, 0);
  assert.equal(e.prefs.get(token), "mock-token");
});
