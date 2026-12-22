// Everything client/ needs from this page. The browser adds the page's origin
// and the device cookie itself. It ignores the Origin header and handshake
// options that a native client has to send.
export function platform() {
  return {
    origin: location.origin,
    fetch: (url, init) => fetch(url, init),
    WebSocket,
    AbortController,
    timers: globalThis,
    // A hidden tab keeps its stream and stays current. A suspended one can
    // miss changes, so read once on return.
    visibility(_visible, refresh) {
      const resume = () => {
        if (!document.hidden) refresh();
      };
      document.addEventListener("visibilitychange", resume);
      return () => document.removeEventListener("visibilitychange", resume);
    },
  };
}
