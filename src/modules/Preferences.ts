import { homepage } from "../../package.json";
import { autoFetchPref, tokenPref } from "../utils/preferences";
import { JlylLogin } from "./JlylLogin";
import { JlylClient, JlylLoginRequiredError } from "./JlylClient";

export class Preferences {
  private static lastActionAt = 0;
  private static statusChecks = new WeakMap<Element, object>();

  static registerPrefsScripts(win: Window) {
    const doc = win.document;
    const tokenInput = doc.getElementById("pdf-fetcher-token") as HTMLInputElement | null;
    if (!tokenInput) {
      return;
    }

    tokenInput.value = String(Zotero.Prefs.get(tokenPref) || "");
    void this.updateLoginStatus(win);

    const autoFetch = doc.getElementById("pdf-fetcher-auto-fetch") as HTMLInputElement | null;
    if (autoFetch) {
      autoFetch.checked = Zotero.Prefs.get(autoFetchPref, true) === true;
      if (!autoFetch.hasAttribute("data-pdf-fetcher-bound")) {
        autoFetch.setAttribute("data-pdf-fetcher-bound", "true");
        autoFetch.addEventListener("change", () => {
          Zotero.Prefs.set(autoFetchPref, autoFetch.checked, true);
        });
      }
    }

    const projectLink = doc.getElementById("pdf-fetcher-project");
    if (projectLink && !projectLink.hasAttribute("data-pdf-fetcher-bound")) {
      projectLink.setAttribute("data-pdf-fetcher-bound", "true");
      projectLink.addEventListener("click", (event) => {
        event.preventDefault();
        Zotero.launchURL(homepage);
      });
    }

    this.bind(doc, "pdf-fetcher-open-site", () => {
      Zotero.launchURL("https://jlyl.jlss.vip");
    });

    this.bind(doc, "pdf-fetcher-login", () => {
      void JlylLogin.open().then((success) => {
        if (success && !win.closed) {
          tokenInput.value = String(Zotero.Prefs.get(tokenPref) || "");
          void this.updateLoginStatus(win, true);
        }
      });
    });

    this.bind(doc, "pdf-fetcher-save", () => {
      this.saveToken(tokenInput.value);
      void this.updateLoginStatus(win);
      Services.prompt.alert(win as unknown as mozIDOMWindowProxy, "pdf-fetcher", "设置已保存。");
    });

    this.bind(doc, "pdf-fetcher-clear-token", () => {
      tokenInput.value = "";
      this.saveToken("");
      void this.updateLoginStatus(win);
      Services.prompt.alert(win as unknown as mozIDOMWindowProxy, "pdf-fetcher", "Token 已清除。");
    });
  }

  private static async updateLoginStatus(win: Window, verified = false) {
    const status = win.document.getElementById("pdf-fetcher-login-status");
    if (!status) return;
    const token = String(Zotero.Prefs.get(tokenPref) || "").trim();
    const check = {};
    this.statusChecks.set(status, check);
    if (!token || verified) {
      status.textContent = token ? "已登录" : "未登录";
      return;
    }

    status.textContent = "正在验证…";
    let message = "已登录";
    try {
      await JlylClient.listTasks(token);
    }
    catch (error) {
      message = error instanceof JlylLoginRequiredError
        ? "登录已失效，请重新登录" : "暂时无法确认登录状态";
    }
    if (!win.closed && this.statusChecks.get(status) === check) {
      status.textContent = message;
    }
  }

  private static bind(doc: Document, id: string, listener: EventListener) {
    const button = doc.getElementById(id);
    if (!button || button.hasAttribute("data-pdf-fetcher-bound")) {
      return;
    }
    button.setAttribute("data-pdf-fetcher-bound", "true");
    button.addEventListener("command", (event) => {
      const now = Date.now();
      if (now - this.lastActionAt < 500) {
        return;
      }
      this.lastActionAt = now;
      listener(event);
    });
  }

  private static saveToken(value: string) {
    Zotero.Prefs.set(tokenPref, String(value || "").trim());
  }
}
