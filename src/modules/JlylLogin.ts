import { JlylClient, JlylLoginRequiredError, JlylUnexpectedResponseError } from "./JlylClient";
import { tokenPref } from "../utils/preferences";

const LOGIN_URL = "https://jlyl.jlss.vip/jss/#/login";

type LoginSession = {
  win: Window;
  promise: Promise<boolean>;
  cancel: () => void;
};

export class JlylLogin {
  private static session?: LoginSession;
  private static actorRegistered = false;
  static onSuccess?: () => void;

  static open(): Promise<boolean> {
    if (this.session) {
      this.session.win.focus();
      return this.session.promise;
    }
    const parent = Zotero.getMainWindow();
    let resolve!: (success: boolean) => void;
    const promise = new Promise<boolean>((done) => { resolve = done; });
    let finished = false;
    let closingForCheck = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let status: Element | undefined;
    const attempted = new Set<string>();
    let win: Window;
    try {
      if (!this.actorRegistered && typeof ChromeUtils.registerWindowActor === "function") {
        ChromeUtils.registerWindowActor("PdfFetcherLogin", {
          child: { esModuleURI: "chrome://pdf-fetcher/content/loginActor.mjs" },
          matches: ["https://jlyl.jlss.vip/*"],
          allFrames: false
        });
        this.actorRegistered = true;
      }
      win = parent.openDialog(
        "chrome://zotero/content/standalone/basicViewer.xhtml", "",
        "chrome,dialog=no,resizable,centerscreen,width=1100,height=800",
        { wrappedJSObject: { uri: LOGIN_URL, options: { allowJavaScript: true } } }
      ) as Window;
    }
    catch {
      this.notify("无法打开内置登录窗口，请在设置中使用手动填写 Token 的备用方式。");
      return Promise.resolve(false);
    }
    const finish = (success: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      this.session = undefined;
      if (!win.closed) win.close();
      resolve(success);
    };
    this.session = { win, promise, cancel: () => finish(false) };
    win.addEventListener("load", (event) => {
      if (event.target !== win.document) return;
      win.addEventListener("unload", (event) => {
        if (event.target === win.document && !closingForCheck) finish(false);
      });
      const doc = win.document;
      const bar = doc.createXULElement("hbox");
      bar.setAttribute("style", "padding: 12px; align-items: center; gap: 12px;");
      status = doc.createXULElement("description");
      status.setAttribute("flex", "1");
      status.textContent = "请在下方聚联官网完成登录；验证成功后本窗口会自动关闭。关闭窗口可取消。";
      const cancel = doc.createXULElement("button");
      cancel.setAttribute("label", "取消登录");
      cancel.addEventListener("command", () => finish(false));
      bar.append(status, cancel);
      doc.getElementById("browser")?.before(bar);
    }, { once: true });

    const poll = async () => {
      if (finished) return;
      if (!addon.data.alive || win.closed) { finish(false); return; }
      // Read only this user-initiated window and the exact official origin.
      const browser = win.document.querySelector("browser") as Element & {
        contentWindow?: Window;
        browsingContext?: { currentWindowGlobal?: {
          getActor(name: string): { sendQuery(name: string): Promise<unknown> };
        } };
      };
      let token = "";
      try {
        let raw: unknown = "";
        if (this.actorRegistered) {
          raw = await browser?.browsingContext?.currentWindowGlobal
            ?.getActor("PdfFetcherLogin").sendQuery("pdf-fetcher:readToken");
        }
        else {
          const content = browser?.contentWindow;
          if (content?.location.origin === "https://jlyl.jlss.vip") {
            raw = content.localStorage.getItem("token");
          }
        }
        if (typeof raw === "string") {
          try {
            const parsed: unknown = JSON.parse(raw);
            token = typeof parsed === "string" ? parsed.trim() : "";
          }
          catch { token = raw.trim(); }
        }
      }
      catch { /* The page can be navigating or showing an external verification page. */ }
      if (finished) return;
      if (token && !attempted.has(token)) {
        attempted.add(token);
        if (status) status.textContent = "正在验证聚联登录状态……";
        try {
          await JlylClient.listTasks(token);
          if (finished || !addon.data.alive || win.closed) { finish(false); return; }
          closingForCheck = true;
          win.close();
          // A second request must work without a live page before committing.
          await JlylClient.listTasks(token);
          if (finished || !addon.data.alive) { finish(false); return; }
          Zotero.Prefs.set(tokenPref, token);
          finish(true);
          this.onSuccess?.();
          this.notify("聚联医疗登录成功，已保存登录状态。");
          return;
        }
        catch (error) {
          if (finished) return;
          if (error instanceof JlylLoginRequiredError && !closingForCheck) {
            if (status) status.textContent = "当前会话无效，请在官网重新完成登录。";
          }
          else {
            finish(false);
            this.notify(error instanceof JlylUnexpectedResponseError ? error.message
              : "登录验证失败，请检查网络后重试；原设置已保留。");
            return;
          }
        }
      }
      if (!finished) timer = setTimeout(() => { void poll(); }, 1000);
    };
    timer = setTimeout(() => { void poll(); }, 1000);
    return promise;
  }

  static cancel() {
    this.session?.cancel();
  }

  static shutdown() {
    this.cancel();
    if (this.actorRegistered) {
      ChromeUtils.unregisterWindowActor("PdfFetcherLogin");
      this.actorRegistered = false;
    }
  }

  private static notify(message: string) {
    new ztoolkit.ProgressWindow("pdf-fetcher", { closeTime: 8000 })
      .createLine({ text: message, progress: 100 }).show();
  }
}
