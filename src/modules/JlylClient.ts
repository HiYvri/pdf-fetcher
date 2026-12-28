import type { ItemMetadata } from "../utils/item";
import { tokenPref } from "../utils/preferences";

export type JlylTaskRecord = {
  taskTitle: string;
  taskCode: string;
  createTime: string;
  taskStatus: number | string;
  uuid: string;
  resourceUuid: string;
  raw: Record<string, unknown>;
};

export class JlylLoginRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JlylLoginRequiredError";
  }
}

export class JlylUnexpectedResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JlylUnexpectedResponseError";
  }
}

export class JlylClient {
  private static readonly baseURL = "https://api.jlss.vip";

  static async submit(metadata: ItemMetadata) {
    const settings = this.getSettings();

    if (!settings.token) {
      throw new JlylLoginRequiredError("尚未配置聚联医疗 token。");
    }

    if (!metadata.queryText) {
      throw new JlylUnexpectedResponseError("当前条目缺少 DOI、PMID、标题和 URL。");
    }

    return this.requestJSON("/search/trans", { content: metadata.queryText });
  }

  static async listTasks(token = this.getSettings().token): Promise<JlylTaskRecord[]> {
    const response = await this.requestJSON("/task/myHelpList", {
      currentPage: 1,
      pageSize: 20,
      data: {
        taskStatus: "",
        startTime: "",
        endTime: ""
      }
    }, token);
    const payload = response?.data;
    // An expired token can also produce code 200 with data: {} here.
    if (payload && typeof payload === "object" && !Array.isArray(payload)
      && Object.keys(payload).length === 0) {
      const account = await this.requestJSON("/yhgl/user/userInfo", {}, token);
      if (!account.data || typeof account.data !== "object" || Array.isArray(account.data)
        || Object.keys(account.data).length === 0) {
        throw new JlylUnexpectedResponseError("暂时无法确认聚联医疗登录状态。");
      }
      return [];
    }
    const rows = payload?.dataList ?? payload?.list ?? payload?.records;

    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object"
      || typeof row.taskTitle !== "string")) {
      throw new JlylUnexpectedResponseError("聚联医疗任务列表格式异常。");
    }

    return rows.map((row) => ({
      taskTitle: String(row.taskTitle || ""),
      taskCode: String(row.taskCode || ""),
      createTime: String(row.createTime || ""),
      taskStatus: row.taskStatus,
      uuid: String(row.uuid || ""),
      resourceUuid: String(row.resourceUuid || ""),
      raw: row
    }));
  }

  static async getDownloadURL(record: JlylTaskRecord): Promise<string> {
    if (!record.resourceUuid || !record.uuid) {
      throw new JlylUnexpectedResponseError("聚联医疗任务缺少下载参数。");
    }

    const response = await this.requestJSON("/task/clickDownload", {
      resourceUuid: record.resourceUuid,
      uuid: record.uuid
    });
    const payload = response?.data || {};
    const signedURL = payload.data;

    if (payload.code !== 0 || !signedURL) {
      throw new JlylUnexpectedResponseError("下载链接获取失败：聚联医疗未返回 PDF 下载链接。");
    }

    return String(signedURL);
  }

  static findMatchingRecord(records: JlylTaskRecord[], metadata: ItemMetadata): JlylTaskRecord | null {
    const queryText = normalize(metadata.queryText);
    if (!queryText) {
      return null;
    }

    return records.find((record) => normalize(record.taskTitle) === queryText) || null;
  }

  private static getSettings() {
    const token = String(Zotero.Prefs.get(tokenPref) || "").trim();
    return { token };
  }

  private static async requestJSON(path: string, body: Record<string, unknown>, token = this.getSettings().token) {
    if (!token) {
      throw new JlylLoginRequiredError("尚未配置聚联医疗 token。");
    }

    const response = await Zotero.HTTP.request("POST", `${this.baseURL}${path}`, {
      body: JSON.stringify(body),
      headers: {
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/json",
        token
      },
      responseType: "text",
      successCodes: false,
      followRedirects: false,
      errorDelayMax: 0,
      debug: false,
      logBodyLength: 0,
      timeout: 60000
    });

    if (response.status === 401) {
      throw new JlylLoginRequiredError("聚联医疗登录状态已失效。");
    }

    const data = this.parseJSON(response.responseText || "");
    if (data?.code === 501) {
      throw new JlylLoginRequiredError("聚联医疗 token 已失效。");
    }

    if (response.status < 200 || response.status >= 300 || data?.code !== 200) {
      // Do not propagate server text: it can echo credentials or signed URLs.
      throw new JlylUnexpectedResponseError(response.status === 403
        ? "聚联医疗拒绝访问（HTTP 403），请检查账号权限。"
        : "聚联医疗请求未成功，请到官网查看或稍后重试。");
    }

    return data;
  }

  private static parseJSON(text: string) {
    try {
      return text ? JSON.parse(text) : null;
    }
    catch (_error) {
      if (/^\s*</.test(text)) {
        throw new JlylUnexpectedResponseError("聚联医疗返回了网页，无法确认登录状态，请检查网络或官网。");
      }
      throw new JlylUnexpectedResponseError("聚联医疗返回了非 JSON 响应。");
    }
  }
}

function normalize(value: string): string {
  return String(value || "").trim().toLowerCase();
}
