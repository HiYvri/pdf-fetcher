// This actor has no page event listeners and only answers a privileged query.
export class PdfFetcherLoginChild extends JSWindowActorChild {
  receiveMessage(message) {
    if (message.name !== "pdf-fetcher:readToken"
      || this.contentWindow.location.origin !== "https://jlyl.jlss.vip") {
      return "";
    }
    return this.contentWindow.localStorage.getItem("token") || "";
  }
}
